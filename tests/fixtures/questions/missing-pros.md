## Q-01 Where should project-scope memory live?
**Why:** The layout decides which files archive and restore touch.
### A
Pros: One memory.json per scope is trivial to hash, archive and restore.
Cons: Related scopes sit in three files that must stay consistent.
### B
Cons: Concurrent scope writes need locking inside one file.
### C
Pros: Matches the mission layout table line for line.
Cons: Promotion has to rewrite two files in one step.
**Custom:** Describe another layout if none of the three fits.
**Status:** open
**Answer:**
