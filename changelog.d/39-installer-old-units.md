### Fixed
- `bridge/install.sh` removes only an old `roon-bridge.service` it wrote itself, and only the enable link that points to it; a unit of the same name written by the user stays (#39).
- `bridge/install.sh` keeps the old unit and its enable link until the new unit is found and enabled, and restores them when that fails (#39, #40).
- `bridge/install.sh` accepts a user unit directory that is a symlink, such as `~/.config/systemd/user` pointing to a directory of another name (#39, #41).
