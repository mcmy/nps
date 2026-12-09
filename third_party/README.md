# Relay dependency snapshots

The root go.mod points to production sources from these upstream revisions.

| Module | Revision |
| --- | --- |
| github.com/djylb/byterate | d970e7688533ed90c45c4277155a6e3420420be0 |
| github.com/zmuxio/zmux-go | v1.6.9 (2a2ae44f1bb26f9b7db81b7e8a280aa46e2292e8) |

The copies include the licenses, Go module metadata and the packages built by nps
and npc. Transport modules such as zmuxquic and zmuxws still come from upstream.
These snapshots allow the managed relay's reservation and handoff changes to be
built from a clean checkout while the dependency APIs are local.
