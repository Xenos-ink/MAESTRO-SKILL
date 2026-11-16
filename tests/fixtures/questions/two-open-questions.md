## Q-01 Where should project-scope memory live?
**Why:** The layout decides which files archive and restore touch, and the guard must know which paths are CLI-only.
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

## Q-02 How should a promotion be logged?
**Why:** Every scope change must stay traceable in the decision log.
### A
Pros: Reuses decisions.jsonl and its id chain, so one log is verified.
Cons: Question decisions and memory moves share one file.
### B
Pros: Keeps memory events in their own log file.
Cons: Two logs must be checked during audit.
### C
Pros: A markdown note next to the memory file is easy to read.
Cons: Not machine-checkable, so audits cannot parse it.
**Custom:** Describe another logging format if none of the three fits.
**Status:** open
**Answer:**
