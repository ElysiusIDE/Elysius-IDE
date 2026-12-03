// elysius-tsnet: Tailscale built into Elysius IDE, so the host of a live session needs no Tailscale
// installation. It joins the host's tailnet in userspace (tsnet: no driver, no administrator rights),
// publishes the session with Tailscale Funnel (public TLS on port 443) and forwards every incoming
// connection to Elysius IDE on 127.0.0.1. Guests connect with ordinary TLS and need nothing at all.
//
// Talks to Elysius with one JSON object per line on stdout. Exits when stdin closes, so it never
// outlives the app.
package main

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net"
	"os"
	"strings"
	"sync"
	"time"

	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tsnet"
)

var outMu sync.Mutex

func emit(v map[string]any) {
	outMu.Lock()
	defer outMu.Unlock()
	b, _ := json.Marshal(v)
	fmt.Println(string(b))
}

func main() {
	dir := flag.String("state", "", "directory for the Tailscale sign-in state")
	host := flag.String("hostname", "elysius-ide", "name of this device on the tailnet")
	forward := flag.String("forward", "", "local address that receives incoming connections")
	flag.Parse()
	if *dir == "" || *forward == "" {
		emit(map[string]any{"type": "fatal", "message": "usage: elysius-tsnet -state DIR -forward 127.0.0.1:PORT"})
		os.Exit(2)
	}
	// Do not upload client logs to Tailscale's logging service.
	os.Setenv("TS_NO_LOGS_NO_SUPPORT", "true")

	go func() { // the app closed its end: leave
		io.Copy(io.Discard, os.Stdin)
		os.Exit(0)
	}()

	s := &tsnet.Server{Dir: *dir, Hostname: *host, Logf: func(string, ...any) {}, UserLogf: func(string, ...any) {}}
	defer s.Close()
	if err := s.Start(); err != nil {
		emit(map[string]any{"type": "fatal", "message": err.Error()})
		os.Exit(1)
	}
	lc, err := s.LocalClient()
	if err != nil {
		emit(map[string]any{"type": "fatal", "message": err.Error()})
		os.Exit(1)
	}
	ctx := context.Background()

	// Wait until signed in, handing the sign-in link to the app.
	lastURL, askedAt := "", time.Time{}
	var st *ipnstate.Status
	for {
		st, err = lc.StatusWithoutPeers(ctx)
		if err == nil {
			if st.BackendState == ipn.Running.String() {
				break
			}
			if st.AuthURL != "" && st.AuthURL != lastURL {
				lastURL = st.AuthURL
				emit(map[string]any{"type": "auth", "url": st.AuthURL})
			} else if st.BackendState == ipn.NeedsLogin.String() && st.AuthURL == "" && time.Since(askedAt) > 15*time.Second {
				askedAt = time.Now()
				lc.StartLoginInteractive(ctx)
			} else if st.BackendState == ipn.NeedsMachineAuth.String() {
				emit(map[string]any{"type": "waiting", "message": "Waiting for the tailnet admin to approve this device."})
				time.Sleep(5 * time.Second)
			}
		}
		time.Sleep(700 * time.Millisecond)
	}
	name := ""
	if st.Self != nil {
		name = strings.TrimSuffix(st.Self.DNSName, ".")
	}
	emit(map[string]any{"type": "running", "name": name})

	// Publish with Funnel. A new Tailscale account has it switched off: ask Tailscale for the page that
	// switches everything on (HTTPS certificates and Funnel) with one button, then wait for it, so the
	// user never has to find any settings.
	var ln net.Listener
	lastSent, askedAt := "", time.Time{}
	for {
		ln, err = s.ListenFunnel("tcp", ":443")
		if err == nil {
			break
		}
		if time.Since(askedAt) > 30*time.Second {
			askedAt = time.Now()
			kind, url, message := "funnelError", "", err.Error()
			c, cancel := context.WithTimeout(ctx, 20*time.Second)
			info, qerr := lc.QueryFeature(c, "funnel")
			cancel()
			if qerr == nil && !info.Complete {
				if info.URL != "" {
					kind, url = "enable", info.URL
				}
				if info.Text != "" {
					message = strings.TrimSpace(info.Text)
				}
			} else if qerr == nil {
				kind, message = "waiting", "Turning on public access."
			}
			if key := kind + url + message; key != lastSent {
				lastSent = key
				emit(map[string]any{"type": kind, "url": url, "message": message})
			}
		}
		time.Sleep(3 * time.Second)
	}
	if st, err = lc.StatusWithoutPeers(ctx); err == nil && st.Self != nil {
		name = strings.TrimSuffix(st.Self.DNSName, ".")
	}
	emit(map[string]any{"type": "ready", "name": name, "port": 443})
	// Fetch the TLS certificate now rather than on the first guest's connection.
	go func() {
		c, cancel := context.WithTimeout(ctx, 2*time.Minute)
		defer cancel()
		if _, _, err := lc.CertPair(c, name); err != nil {
			emit(map[string]any{"type": "certError", "message": err.Error()})
		} else {
			emit(map[string]any{"type": "certReady"})
		}
	}()

	for {
		conn, err := ln.Accept()
		if err != nil {
			emit(map[string]any{"type": "fatal", "message": err.Error()})
			return
		}
		go serve(conn, *forward)
	}
}

// remoteOf finds the real source of a connection (a guest behind Funnel).
func remoteOf(c net.Conn) string {
	if t, ok := c.(*tls.Conn); ok {
		if f, ok := t.NetConn().(*ipn.FunnelConn); ok {
			return f.Src.Addr().String()
		}
	}
	h, _, err := net.SplitHostPort(c.RemoteAddr().String())
	if err != nil {
		return "unknown"
	}
	return h
}

func serve(c net.Conn, forward string) {
	defer c.Close()
	local, err := net.DialTimeout("tcp", forward, 5*time.Second)
	if err != nil {
		return
	}
	defer local.Close()
	// First line tells Elysius who is really connecting (for its wrong-code lockout).
	if _, err := fmt.Fprintf(local, "PROXY %s\n", remoteOf(c)); err != nil {
		return
	}
	done := make(chan struct{}, 2)
	go func() { io.Copy(local, c); done <- struct{}{} }()
	go func() { io.Copy(c, local); done <- struct{}{} }()
	<-done
}
