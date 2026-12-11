### Fixed
- The bridge service starts when the path to Node.js contains a `$` (#22).
- Media keys follow the zone shown in the widget again after the bridge reconnects,
  even when the first request fails: the widget retries until the bridge confirms it (#25).
- A fixed Roon Core address written as a fully qualified name with a trailing dot
  (`core.example.com.`) is accepted, also from an older `env` file (#26).
- The bridge saves the widget's Core address in the configuration directory chosen
  at install time, next to its `env` file. Run `bridge/install.sh` again to apply;
  an address saved before is carried over (#27).
- `bridge/install.sh` puts the service unit where the systemd user manager looks for
  it, also when the installer runs with another `XDG_CONFIG_HOME` (#27).
- When saving a fixed address fails, the address field stays open with what was
  typed, so it can be saved again (#28).
