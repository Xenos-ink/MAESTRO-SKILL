## Q-01 Where should project-scope memory live?
### A
Pros: One memory.json per scope is trivial to hash, archive and restore.
Cons: Related scopes sit in three files that must stay consistent.
### B
Pros: A single memory.json with a scope field keeps writes atomic.
Cons: Concurrent scope writes need locking inside one file.
### C
Pros: Matches the mission layout table line for line.
Cons: Promotion has to rewrite two files in one step.
**Custom:** Describe another layout if none of the three fits.
**Status:** open
**Answer:**
