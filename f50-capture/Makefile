.DEFAULT_GOAL := build

VERSION ?= $(shell test -f ../VERSION && cat ../VERSION || echo 0.1.0)
GO      ?= go
DIST    := $(CURDIR)/dist
LDFLAGS := -s -w -X main.appVersion=$(VERSION)

.PHONY: build device test vet clean

## build: host binary (dist/f50-capture)
build:
	@mkdir -p $(DIST)
	$(GO) build -trimpath -ldflags "$(LDFLAGS)" -o $(DIST)/f50-capture ./cmd/f50-capture

## device: static linux/arm64 binary for the F50
device:
	@mkdir -p $(DIST)
	CGO_ENABLED=0 GOOS=linux GOARCH=arm64 $(GO) build -trimpath -ldflags "$(LDFLAGS)" -o $(DIST)/f50-capture-linux-arm64 ./cmd/f50-capture
	@ls -l $(DIST)/f50-capture-linux-arm64 | awk '{printf "%s: %.1f MB\n", $$NF, $$5/1048576}'

## test: run go vet and unit/integration tests
test: vet
	$(GO) test -race ./...

vet:
	$(GO) vet ./...

clean:
	rm -rf $(DIST)
