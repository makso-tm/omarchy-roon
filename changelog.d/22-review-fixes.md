### Fixed
- The bridge service starts when the path to Node.js contains a `$` (#22).
- Media keys follow the zone shown in the widget again after the bridge reconnects,
  even when the first request fails: the widget retries until the bridge confirms it (#25).
- A fixed Roon Core address written as a fully qualified name with a trailing dot
  (`core.example.com.`) is accepted, also from an older `env` file (#26).
- The bridge saves the widget's Core address in the configuration directory chosen
  at install time, next to its `env` file. Run `bridge/install.sh` again to apply;
  an address saved before is carried over (#27).
- `bridge/install.sh` puts the service unit in the user directory of the systemd user
  manager's unit search path, also when the installer runs with another
  `XDG_CONFIG_HOME`, and removes an older copy only once the manager finds the new
  one (#27).
- A carried-over Core address is set aside (`settings.json.migrated`) so it does not
  come back after `uninstall.sh --purge` and a new install (#27).
- `ROON_PORT` in the `env` file must be a whole number; any other value is ignored and
  the bridge searches the network (#26).
- When saving a fixed address fails, the address field stays open with what was
  typed, so it can be saved again (#28).
- Choosing automatic discovery while a fixed address is still being saved is no
  longer lost: the last choice wins (#28).
