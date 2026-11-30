.PHONY: release

# Push a tag for the committed checkout; GitHub Actions builds and publishes its assets.
release:
	sh scripts/release/make-release.sh --push-tag
