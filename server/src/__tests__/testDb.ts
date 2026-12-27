import { createDbClient, DbClient } from '../db/client.js';

type Row = Record<string, any>;

class MockSupabaseQueryBuilder implements PromiseLike<{
  data: any;
  error: any;
  count?: number | null;
}> {
  private op: 'select' | 'insert' | 'upsert' | 'update' | 'delete' = 'select';
  private payload: any = null;
  private onConflictCol: string | null = null;
  private selectOpts: { head?: boolean; count?: 'exact' } = {};
  private filters: Array<(row: Row) => boolean> = [];
  private orders: Array<{ col: string; asc: boolean }> = [];
  private limitVal: number | null = null;
  private expectSingle: 'single' | 'maybeSingle' | null = null;
  private returnSelected = false;

  constructor(
    private tables: Map<string, Row[]>,
    private tableName: string
  ) {}

  private getTable(): Row[] {
    if (!this.tables.has(this.tableName)) {
      this.tables.set(this.tableName, []);
    }
    return this.tables.get(this.tableName)!;
  }

  select(_cols?: string, opts?: { head?: boolean; count?: 'exact' }) {
    if (this.op === 'select') {
      this.selectOpts = opts ?? {};
    } else {
      this.returnSelected = true;
    }
    return this;
  }

  insert(rows: Row | Row[]) {
    this.op = 'insert';
    this.payload = Array.isArray(rows) ? rows : [rows];
    return this;
  }

  upsert(rows: Row | Row[], opts?: { onConflict?: string }) {
    this.op = 'upsert';
    this.payload = Array.isArray(rows) ? rows : [rows];
    this.onConflictCol = opts?.onConflict ?? 'id';
    return this;
  }

  update(patch: Row) {
    this.op = 'update';
    this.payload = patch;
    return this;
  }

  delete() {
    this.op = 'delete';
    return this;
  }

  eq(col: string, val: unknown) {
    this.filters.push((r) => r[col] === val);
    return this;
  }

  neq(col: string, val: unknown) {
    this.filters.push((r) => r[col] !== val);
    return this;
  }

  ilike(col: string, val: string) {
    const target = String(val).toLowerCase();
    this.filters.push((r) => String(r[col] ?? '').toLowerCase() === target);
    return this;
  }

  in(col: string, vals: unknown[]) {
    const set = new Set(vals);
    this.filters.push((r) => set.has(r[col]));
    return this;
  }

  is(col: string, val: unknown) {
    this.filters.push((r) => (r[col] ?? null) === val);
    return this;
  }

  order(col: string, opts?: { ascending?: boolean }) {
    this.orders.push({ col, asc: opts?.ascending !== false });
    return this;
  }

  limit(n: number) {
    this.limitVal = n;
    return this;
  }

  single() {
    this.expectSingle = 'single';
    return this;
  }

  maybeSingle() {
    this.expectSingle = 'maybeSingle';
    return this;
  }

  private exec(): { data: any; error: any; count?: number | null } {
    const rows = this.getTable();

    if (this.op === 'insert') {
      const inserted = (this.payload as Row[]).map((r) => ({ ...r }));
      for (const r of inserted) rows.push(r);
      if (this.expectSingle) {
        return { data: inserted[0] ?? null, error: null };
      }
      return { data: this.returnSelected ? inserted : null, error: null };
    }

    if (this.op === 'upsert') {
      const key = this.onConflictCol ?? 'id';
      const upserted: Row[] = [];
      for (const item of this.payload as Row[]) {
        const idx = rows.findIndex((r) => r[key] === item[key]);
        const copy = { ...item };
        if (idx >= 0) {
          rows[idx] = { ...rows[idx], ...copy };
          upserted.push(rows[idx]);
        } else {
          rows.push(copy);
          upserted.push(copy);
        }
      }
      return { data: this.returnSelected ? upserted : null, error: null };
    }

    if (this.op === 'update') {
      const updated: Row[] = [];
      for (let i = 0; i < rows.length; i++) {
        if (this.filters.every((f) => f(rows[i]))) {
          rows[i] = { ...rows[i], ...this.payload };
          updated.push({ ...rows[i] });
        }
      }
      if (this.expectSingle) {
        return { data: updated[0] ?? null, error: null };
      }
      return { data: this.returnSelected ? updated : null, error: null };
    }

    if (this.op === 'delete') {
      const kept: Row[] = [];
      const deleted: Row[] = [];
      for (const r of rows) {
        if (this.filters.every((f) => f(r))) deleted.push(r);
        else kept.push(r);
      }
      this.tables.set(this.tableName, kept);
      return { data: this.returnSelected ? deleted : null, error: null };
    }

    // select
    let matched = rows.filter((r) => this.filters.every((f) => f(r))).map((r) => ({ ...r }));
    if (this.orders.length > 0) {
      matched.sort((a, b) => {
        for (const o of this.orders) {
          if (a[o.col] < b[o.col]) return o.asc ? -1 : 1;
          if (a[o.col] > b[o.col]) return o.asc ? 1 : -1;
        }
        return 0;
      });
    }
    const totalCount = matched.length;
    if (this.limitVal !== null) {
      matched = matched.slice(0, this.limitVal);
    }
    if (this.selectOpts.head) {
      return { data: null, error: null, count: totalCount };
    }
    if (this.expectSingle === 'single') {
      if (matched.length === 0) {
        return { data: null, error: { message: 'Row not found' } };
      }
      return { data: matched[0], error: null };
    }
    if (this.expectSingle === 'maybeSingle') {
      return { data: matched[0] ?? null, error: null };
    }
    return {
      data: matched,
      error: null,
      count: this.selectOpts.count === 'exact' ? totalCount : undefined,
    };
  }

  then<TResult1 = { data: any; error: any; count?: number | null }, TResult2 = never>(
    onfulfilled?:
      | ((value: { data: any; error: any; count?: number | null }) => TResult1 | PromiseLike<TResult1>)
      | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
  ): PromiseLike<TResult1 | TResult2> {
    try {
      return Promise.resolve(this.exec()).then(onfulfilled, onrejected);
    } catch (err) {
      return Promise.reject(err).then(onfulfilled, onrejected);
    }
  }
}

export async function createTestDb(): Promise<DbClient> {
  if (process.env.TEST_SUPABASE_URL && process.env.TEST_SUPABASE_SECRET_KEY) {
    return createDbClient({
      url: process.env.TEST_SUPABASE_URL,
      secretKey: process.env.TEST_SUPABASE_SECRET_KEY,
    });
  }

  const tables = new Map<string, Row[]>();
  return {
    from(table: string) {
      return new MockSupabaseQueryBuilder(tables, table);
    },
  } as unknown as DbClient;
}
