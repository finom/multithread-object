# Security policy

## Supported versions

The latest published release is supported.

## Reporting a vulnerability

Report privately through GitHub's [security advisory form](https://github.com/finom/multithread-object/security/advisories/new). Please do not open a public issue.

The package has no runtime dependencies and performs no I/O.

Every thread that holds the buffer can read and change the value: the lock keeps updates from being lost, it does not keep anyone out. Share the buffer only with code you trust.
