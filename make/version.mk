# SemVer-safe (no leading zeros), as Cargo, npm, and Go require: 26.1211.1107.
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
	@command -v node >/dev/null 2>&1 || { echo "update-version needs Node.js" >&2; exit 1; }
	@node scripts/update-version.mjs '$(VERSION)'
endif
