## Q-01 Where should project-scope memory live?
**Why:** The layout decides which files archive and restore touch.
### A
Pros: One memory.json per scope is trivial to hash, archive and restore.
Cons: Related scopes sit in three files that must stay consistent.
### B
Pros: A single memory.json with a scope field keeps writes atomic.
Cons: Concurrent scope writes need locking inside one file.
**Custom:** Describe another layout if none of the options fits.
**Status:** open
**Answer:**
