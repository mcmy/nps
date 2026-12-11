package server

import "testing"

func TestDashboardPublicAddresses(t *testing.T) {
	for _, tc := range []struct {
		name, configured, ipv4, ipv6 string
		want                         string
	}{
		{"NAT with explicit public IP", "8.8.4.4", "192.168.0.1", "::1", "8.8.4.4"},
		{"autodetection behind NAT", "0.0.0.0, ::, LOCALHOST.", "192.168.0.1", "::1", ""},
		{"multiple explicit addresses", "8.8.4.4, [2606:4700::1111]", "8.8.4.4", "::1", "8.8.4.4 · 2606:4700::1111"},
		{"no configured address", "", "8.8.4.4", "::1", "8.8.4.4"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := dashboardPublicAddresses(tc.configured, tc.ipv4, tc.ipv6); got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
	}
}
