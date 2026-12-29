Committed locally as `54ca579b` on `rest`. Nothing pushed.

- Startup and wake now share the 40-second caller deadline.
- Wakes exceeding 1,500 ms produce one warning.
- Updated the module comment and documentation.

**Server suite: 175 passed, 3 platform skips, 0 failures.**

Fake-clock tests confirmed that a five-second wake returns fresh rows and sends exactly once, while a wake exceeding 40 seconds refuses waiting calls without executing them later. Exactly 1,500 ms produces no warning.