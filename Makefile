# Wolf van Doomstein build helpers.
VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
BIN     := bin/wolfvandoomstein
GOFLAGS := -trimpath -buildvcs=false
LDFLAGS := -s -w -X main.version=$(VERSION)
DISTNAME := wolfvandoomstein-$(VERSION)-$(shell go env GOOS)-$(shell go env GOARCH)

# CGO must be off: the sandbox uses syscall.AllThreadsSyscall, which is only
# available in cgo-free binaries. The result is a fully static executable.
export CGO_ENABLED=0

# make run PORT=9000 ARGS="-default-difficulty hard"
PORT ?= 8080
ARGS ?=

.PHONY: all build run test test-js vet fmt lint clean install uninstall certs dist

all: build

build:
	go build $(GOFLAGS) -ldflags '$(LDFLAGS)' -o $(BIN) ./cmd/wolfvandoomstein

# Serves the client from web/static (no rebuild needed after client edits).
# The sandbox stays on; scores go to ./data.
run: build
	$(BIN) -port $(PORT) -data-dir data -static-dir web/static -log-level debug -access-log $(ARGS)

test:
	go test ./...

# headless client tests: translations, level solvability, simulation and boss fights (needs node)
test-js:
	node --test tools/i18n.test.mjs
	node tools/simtest.mjs
	node tools/bosstest.mjs

# also vet for another architecture and OS, so platform specific code stays
# behind build tags
vet:
	go vet ./...
	GOOS=linux GOARCH=arm64 go vet ./...
	GOOS=darwin GOARCH=arm64 go vet ./...

fmt:
	gofmt -s -w cmd internal web

lint: vet
	@test -z "$$(gofmt -s -l cmd internal web)" || { gofmt -s -l cmd internal web; echo "run 'make fmt'"; exit 1; }
	@if command -v node >/dev/null 2>&1; then \
		for f in $$(find web/static -name '*.js' -o -name '*.mjs' 2>/dev/null); do \
			node --check "$$f" || exit 1; \
		done; echo "node --check: ok"; \
	else echo "node not found; JavaScript syntax check skipped"; fi
	@if command -v shellcheck >/dev/null 2>&1; then shellcheck scripts/*.sh deploy/selinux/build.sh; \
	else echo "shellcheck not found; shell script check skipped"; fi

# self-signed certificate (localhost, 127.0.0.1, ::1) into ./certs
certs:
	scripts/gen-selfsigned.sh -o certs

install: build
	sudo scripts/install.sh -b $(BIN)

uninstall:
	sudo scripts/install.sh --uninstall

# release archive: binary, configuration examples, deployment files, docs
dist: build
	mkdir -p dist/$(DISTNAME)/bin
	cp $(BIN) dist/$(DISTNAME)/bin/
	cp -r configs deploy scripts LICENSE README.md dist/$(DISTNAME)/
	if [ -d docs ]; then cp -r docs dist/$(DISTNAME)/; fi
	tar -C dist -czf dist/$(DISTNAME).tar.gz $(DISTNAME)
	rm -r dist/$(DISTNAME)
	@echo "created dist/$(DISTNAME).tar.gz"

clean:
	rm -f $(BIN)
	rm -f dist/*.tar.gz
