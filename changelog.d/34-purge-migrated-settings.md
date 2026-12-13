### Fixed
- `bridge/uninstall.sh --purge` also removes the `settings.json.migrated` copy that the installer set aside under the user manager's old configuration root, including one an earlier version set aside; a copy that cannot be removed no longer stops the rest of the cleanup (#34).
