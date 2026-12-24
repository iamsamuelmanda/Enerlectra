// An in-memory stand-in for the Supabase admin client.
//
// It exists so the fixture lifecycle can be exercised without a database: the
// failure-injection tests drive the real setup helpers against this double and
// assert that an interrupted setup leaves no synthetic account behind.
//
// It is deliberately small. It models the handful of operations the live suites
// perform, and it models failure injection per operation so that a setup can
// be interrupted at any step.

import crypto from 'node:crypto';

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

class FakeQuery {
  constructor(db, table) {
    this.db = db;
    this.table = table;
    this.mode = 'select';
    this.payload = null;
    this.filters = [];
    this.countMode = null;
    this.head = false;
    this.selected = null;
    this.selectError = null;
  }

  select(columns, options = {}) {
    if (this.mode === 'select') {
      if (options?.count) this.countMode = options.count;
      if (options?.head) this.head = true;
      this.selected = columns;
      // The double models PostgREST's column validation, so a check that names
      // a column the table does not have fails the same way it would fail
      // against the real database.
      const declared = this.db.schema[this.table];
      if (declared && typeof columns === 'string') {
        const requested = columns
          .split(',')
          .map((column) => column.trim())
          .filter(Boolean)
          .filter((column) => column !== '*');
        const unknown = requested.filter((column) => !declared.includes(column));
        if (unknown.length) {
          this.selectError = `column ${this.table}.${unknown[0]} does not exist`;
        }
      }
    }
    return this;
  }

  insert(values) {
    this.mode = 'insert';
    this.payload = values;
    return this;
  }

  update(values) {
    this.mode = 'update';
    this.payload = values;
    return this;
  }

  delete() {
    this.mode = 'delete';
    return this;
  }

  eq(column, value) {
    this.filters.push({ type: 'eq', column, value });
    return this;
  }

  in(column, values) {
    this.filters.push({ type: 'in', column, values: [...values] });
    return this;
  }

  order() {
    return this;
  }

  limit() {
    return this;
  }

  textSearch() {
    return this;
  }

  single() {
    return this.execute().then((result) => {
      const rows = result.data ?? [];
      if (!rows.length) {
        return { data: null, error: result.error ?? { message: 'no rows returned' } };
      }
      return { data: rows[0], error: null };
    });
  }

  maybeSingle() {
    return this.execute().then((result) => {
      const rows = result.data ?? [];
      return { data: rows[0] ?? null, error: result.error ?? null };
    });
  }

  then(onFulfilled, onRejected) {
    return this.execute().then(onFulfilled, onRejected);
  }

  matches(row) {
    return this.filters.every((filter) => {
      if (filter.type === 'eq') return row[filter.column] === filter.value;
      return filter.values.includes(row[filter.column]);
    });
  }

  async execute() {
    const key = `${this.mode}:${this.table}`;
    this.db.operations.push(key);
    const queued = this.db.failures.get(key);
    if (queued?.length) {
      const message = queued.shift();
      return { data: null, error: { message } };
    }
    if (this.mode === 'select' && this.selectError) {
      return { data: null, error: { message: this.selectError } };
    }

    const table = this.db.table(this.table);

    if (this.mode === 'insert') {
      const row = { id: crypto.randomUUID(), ...clone(this.payload) };
      table.set(row.id, row);
      return { data: [clone(row)], error: null };
    }

    if (this.mode === 'update') {
      const updated = [];
      for (const [id, row] of table.entries()) {
        if (!this.matches(row)) continue;
        const next = { ...row, ...clone(this.payload) };
        table.set(id, next);
        updated.push(clone(next));
      }
      return { data: updated, error: null };
    }

    if (this.mode === 'delete') {
      const removed = [];
      for (const [id, row] of [...table.entries()]) {
        if (!this.matches(row)) continue;
        table.delete(id);
        removed.push(clone(row));
      }
      return { data: removed, error: null };
    }

    const selected = [...table.values()].filter((row) => this.matches(row)).map(clone);
    if (this.countMode === 'exact') {
      return { data: this.head ? null : selected, count: selected.length, error: null };
    }
    return { data: selected, error: null };
  }
}

/**
 * Creates the in-memory admin double.
 *
 * @param {object} [options]
 * @param {Record<string, Array<object>>} [options.seed] Rows that already exist
 *   before the run. They model resources the current run did not create, and
 *   the cleanup pass must leave them untouched.
 * @param {Record<string, Array<string>>} [options.schema] The columns each
 *   table has. When a table is declared, the double rejects a select that
 *   names a column the table does not have, exactly as PostgREST does. That
 *   matters for the tables in this repository that have no `id` column.
 */
export function createFakeAdmin({ seed = {}, schema = {} } = {}) {
  const tables = new Map();
  const failures = new Map();
  const authUsers = new Map();
  const operations = [];

  const db = {
    tables,
    failures,
    operations,
    schema,
    table(name) {
      if (!tables.has(name)) tables.set(name, new Map());
      return tables.get(name);
    },
    /** Queues a one-shot failure for an operation such as `insert:actors`. */
    failNext(operation, message) {
      const queued = failures.get(operation) ?? [];
      queued.push(message);
      failures.set(operation, queued);
    },
    /** Inserts a row that this run did not create. */
    seedRow(table, row) {
      const declared = schema[table];
      const stored = { ...clone(row) };
      if (declared && !declared.includes('id')) delete stored.id;
      else if (stored.id === undefined) stored.id = crypto.randomUUID();
      const key = stored.id ?? crypto.randomUUID();
      db.table(table).set(key, stored);
      return stored;
    },
    /** Inserts an auth user that this run did not create. */
    seedAuthUser(user) {
      const stored = { id: user.id ?? crypto.randomUUID(), ...clone(user) };
      authUsers.set(stored.id, stored);
      return stored;
    },
    rows(table) {
      return [...db.table(table).values()].map(clone);
    },
    authUserIds() {
      return [...authUsers.keys()];
    },
    from(table) {
      return new FakeQuery(db, table);
    },
    auth: {
      admin: {
        async createUser({ email, password }) {
          const queued = failures.get('auth:createUser');
          if (queued?.length) {
            const message = queued.shift();
            return { data: { user: null }, error: { message } };
          }
          const user = { id: crypto.randomUUID(), email, password };
          authUsers.set(user.id, user);
          return { data: { user: clone(user) }, error: null };
        },
        async deleteUser(id) {
          const queued = failures.get('auth:deleteUser');
          if (queued?.length) {
            const message = queued.shift();
            return { data: null, error: { message } };
          }
          if (!authUsers.has(id)) {
            return { data: null, error: { message: 'User not found' } };
          }
          authUsers.delete(id);
          return { data: {}, error: null };
        },
        async getUserById(id) {
          if (!authUsers.has(id)) {
            return { data: { user: null }, error: { message: 'User not found' } };
          }
          return { data: { user: clone(authUsers.get(id)) }, error: null };
        },
      },
    },
  };

  for (const [table, rows] of Object.entries(seed)) {
    for (const row of rows) db.seedRow(table, row);
  }

  return db;
}
