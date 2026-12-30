# Stage the build over SSH, publish its files alongside LuCI, then replace the entry HTML in one rename.
# COPYFILE_DISABLE keeps macOS metadata out of the tar stream.

define push
	COPYFILE_DISABLE=1 tar --no-xattrs --no-mac-metadata --exclude '*/.*' -cf - -C dist . \
		-C "$(abspath ../systems/openwrt/overlay/etc/uci-defaults)" 93-f50-web \
		-C "$(abspath ../f50d/openwrt)" web-permissions.sh | \
		ssh $(SSH_OPTS) $(1) 'set -e; \
			if [ ! -f /etc/openwrt_release ] || [ ! -x /usr/sbin/f50d ]; then \
				echo "The SSH target is not running F50 OpenWrt." >&2; exit 1; \
			fi; \
			exec 9>/tmp/f50-web-deploy.lock; flock -x 9; \
			umask 022; \
			stage=$$(mktemp -d /www/.f50-web.XXXXXX); trap "rm -rf $$stage" EXIT; \
			tar -C "$$stage" -xf -; test -s "$$stage/index.html"; test -d "$$stage/assets/f50-web"; \
			for entry in "$$stage"/*; do \
				case "$$entry" in "$$stage/index.html"|"$$stage/93-f50-web"|"$$stage/web-permissions.sh") continue ;; esac; \
				cp -R "$$entry" /www/; \
			done; \
			sh "$$stage/web-permissions.sh" "$$stage" /www "$$stage/index.html"; \
			mv -f "$$stage/index.html" /www/index.html; \
			sh "$$stage/93-f50-web" restart; \
			for asset in /www/assets/f50-web/*; do \
				[ -e "$$stage/assets/f50-web/$${asset##*/}" ] || rm -f "$$asset"; \
			done'
	@echo "deployed to $(1):/www"
endef

.PHONY: deploy deploy-stage
deploy: update-version build
	$(call push,$(DEVICE))

deploy-stage: update-version build-stage
	$(call push,$(STAGE_DEVICE))
