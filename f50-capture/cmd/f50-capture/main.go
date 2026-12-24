package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"f50-capture/internal/api"
	"f50-capture/internal/ca"
	"f50-capture/internal/proxy"
	"f50-capture/internal/store"
)

var appVersion = "dev"

func main() {
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}

	switch os.Args[1] {
	case "version", "-version", "--version":
		fmt.Printf("f50-capture %s\n", appVersion)
	case "serve":
		if err := runServe(os.Args[2:]); err != nil {
			log.Fatalf("f50-capture serve: %v", err)
		}
	default:
		usage()
		os.Exit(2)
	}
}

func usage() {
	fmt.Fprintf(os.Stderr, "Usage:\n")
	fmt.Fprintf(os.Stderr, "  f50-capture version\n")
	fmt.Fprintf(os.Stderr, "  f50-capture serve [--listen 127.0.0.1:17893] [--token-file /etc/f50d/capture/token] [--ca-dir /etc/f50d/capture/ca]\n")
}

func runServe(args []string) error {
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	listenAddr := fs.String("listen", "127.0.0.1:17893", "control API listen address")
	tokenFile := fs.String("token-file", "/etc/f50d/capture/token", "path to bearer auth token file")
	caDir := fs.String("ca-dir", "/etc/f50d/capture/ca", "directory for Root CA cert and key")
	if err := fs.Parse(args); err != nil {
		return err
	}

	rawToken, err := os.ReadFile(*tokenFile)
	if err != nil {
		return fmt.Errorf("read token file %q: %w", *tokenFile, err)
	}
	token := strings.TrimSpace(string(rawToken))
	if token == "" {
		return fmt.Errorf("token file %q is empty", *tokenFile)
	}

	caMgr, err := ca.NewManager(*caDir)
	if err != nil {
		return fmt.Errorf("init CA manager: %w", err)
	}

	flowStore := store.New(store.DefaultMaxFlows)
	engine := proxy.NewEngine(caMgr, flowStore)
	srv := api.NewServer(appVersion, token, caMgr, flowStore, engine)

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)

	errCh := make(chan error, 1)
	go func() {
		log.Printf("f50-capture %s listening on %s", appVersion, *listenAddr)
		if err := srv.ListenAndServe(*listenAddr); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
		close(errCh)
	}()

	select {
	case sig := <-sigCh:
		log.Printf("received signal %s, shutting down", sig)
		engine.Stop()
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return srv.Shutdown(ctx)
	case err := <-errCh:
		engine.Stop()
		return err
	}
}
