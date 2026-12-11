# SemVer-safe (no leading zeros), matching one-node/app/make/version.mk: 26.1211.1107.
VERSION ?= $(shell node -e "\
  const d=new Date(new Date().toLocaleString('en-US',{timeZone:'Asia/Shanghai'}));\
  const y=String(d.getFullYear()).slice(-2);\
  const m=d.getMonth()+1;\
  const date=Number(String(m)+String(d.getDate()).padStart(2,'0'));\
  const time=d.getHours()*100+d.getMinutes();\
  process.stdout.write(y+'.'+date+'.'+time);\
")

.PHONY: update-version
update-version:
ifeq ($(SKIP_VERSION_UPDATE),1)
	@true
else
	@command -v node >/dev/null || { echo "update-version needs Node.js" >&2; exit 1; }
	@test -f package.json || { echo "no package.json here" >&2; exit 1; }
	@if [ -f ../scripts/update-version.mjs ]; then \
		node ../scripts/update-version.mjs '$(VERSION)'; \
	else \
		node -e "const fs=require('fs');const p=JSON.parse(fs.readFileSync('package.json','utf8'));p.version='$(VERSION)';fs.writeFileSync('package.json',JSON.stringify(p,null,2)+'\n')"; \
		echo "version $(VERSION)"; \
	fi
endif
