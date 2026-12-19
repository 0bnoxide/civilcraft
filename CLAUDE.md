# CivilCraft: notes for coding agents

## Code graph (codebase-memory-mcp)

`.mcp.json` registers [codebase-memory-mcp](https://github.com/DeusData/codebase-memory-mcp), a local server that
indexes this repo into a queryable code graph. It needs the `codebase-memory-mcp` binary on `PATH`
(its README covers install on Windows, macOS and Linux). `.cbmignore` keeps translations, compiled help,
fixtures and the test library's JSON data out of the index.

First use in a checkout: call `index_repository` with the repo's absolute path (about a minute), then
`list_projects` for the project name; the name comes from the path, so it differs per machine. Indexing
is not automatic unless `auto_index` is turned on.

Prefer the graph over grep for structure:

- **Where is X defined:** `search_graph` with a `name_pattern` (case classes such as `[Ll]and[Xx]ml`; inline
  flags like `(?i)` are rejected).
- **Who calls X / what X calls:** `trace_path` (`direction: inbound` or `outbound`).
- **Read one function:** `get_code_snippet` by qualified name, or `get_file_outline` for a file.
- **Blast radius of a diff:** `detect_changes`.

Use grep or `search_code` for literal strings, data files, and anything `.cbmignore` excludes. Calls made
through UI event handlers, add-on loading or other dynamic dispatch often have no `CALLS` edge, so a function
with no callers in the graph is not proof it is unused; check the source before saying so.

## Scratch worktrees (Greg's PC)

Create scratch worktrees under `D:\dev\scratch-worktrees\civilcraft\<task>\` with the launcher, which makes a
registered, detached worktree:

```powershell
& 'D:\dev\scratch-worktrees\New-ScratchWorktree.ps1' `
    -Repo 'C:\Users\ichbi\dev\civilcraft' -Project civilcraft -Task <task> -StartRef origin/main
```

Keep the task's evidence and replay output inside its task folder, never in `C:\Users\ichbi\dev`. Once the work is
merged, remove the worktree with `git worktree remove`, following the junction rule below. Cleanup reports and
recovery archives go in `D:\dev\housekeeping\`.

## Junctions and symlinks: deletion hazard

A recursive delete, copy or move follows an NTFS junction or a symlink into the folder it points at, which can be
the main checkout or `devshell/vendor`. Before removing a worktree or any folder:

- **List reparse points first:** `dir /AL /S <folder>` (cmd) or
  `Get-ChildItem -Recurse -Force -Attributes ReparsePoint` (PowerShell); `find <folder> -type l` elsewhere.
- **Remove each link itself first:** `rmdir <link>` (cmd) or `(Get-Item <link>).Delete()` (PowerShell) removes a
  junction without touching its target. Never delete recursively through one.
- **Prefer `git worktree remove`** over deleting a worktree folder by hand.
- **Unsure what a link points at:** stop and ask.

`npm test` makes only relative symlinks and stops with a message on Windows when symlinks are refused; it never
makes junctions.
