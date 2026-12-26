# Database queries and schema changes
Use when adding or changing tables, columns, indexes or database queries.

- Read how the project already stores data and migrates it, and go through its storage functions instead of adding queries in new places.
- Pass values as query parameters. Never build a query by joining strings; names that cannot be parameters must come from a fixed list.
- Change the schema with a new migration. Do not edit one that may already have been applied.
- Think about rows that already exist: a new required column needs a default or a filling step.
- Dropping or renaming a column or changing its type can lose data. Prefer adding the new one, copying, and removing the old one in a later change, and tell the user.
- Let the database enforce what must be true, with unique, not-null and foreign key rules.
- Put writes that belong together in one transaction.
- Do not run a query inside a loop when one query can fetch everything.
- Limit how many rows a list query can return, and add an index for columns you filter or sort large tables by.

You cannot run a migration or try a query. Say in your summary what the user needs to run, what it changes in existing data, and whether it can be undone. If your allowed files include tests, cover an empty database and one that already has old rows.
