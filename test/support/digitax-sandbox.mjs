/**
 * DigiTax's test system in memory. Every rule here was seen on the real one on 31 December 2026:
 * numbers are used once, goods come off its count the moment a sale is accepted, items need a moment to reach ZRA,
 * a class can never be changed, and the same item cannot be on two lines. `faults` makes the network misbehave.
 * Its test business receives no supplier bills or imports, so those follow its documentation and have not been seen.
 */
export function digitaxSandbox({ test = true, account = 'zrabranch_ci' } = {}) {
  const items = new Map(), purchases = [], imports = [], suppliers = new Map(), sales = [], faults = [], calls = [];
  let n = 0, clock = () => new Date();
  const state = { items, purchases, imports, suppliers, sales, faults, calls, key: 'ci-digitax-test-key', test, account, zra: 'COMPLETED', setClock: next => { clock = next; } };
  const vatRate = { A: 16, C3: 0, D: 0 }, round = value => Math.round(value * 10_000) / 10_000;
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const no = (code, message, metadata) => reply(code, { message, code: String(code), metadata });
  const page = (rows, url) => {
    const size = Number(url.searchParams.get('page_size') ?? 20); if (size > 20) return no(400, 'page_size too large');
    const newest = [...rows].reverse(), after = url.searchParams.get('after'), from = after ? newest.findIndex(row => row.id === after) + 1 : 0, data = newest.slice(from, from + size);
    return reply(200, { data: data.map(show), pagination: { page_size: size, ...(from + size < newest.length ? { next: data.at(-1).id } : {}) } });
  };
  const show = ({ polls, ...row }) => row;
  function answer(method, path, url, body) {
    if (path === '/info') return reply(200, { id: state.account, tax_pin: '2002720806', is_test: state.test, is_live: true });
    if (path === '/items' && method === 'GET') return page([...items.values()], url);
    if (path === '/items' && method === 'POST') {
      if (body.item_class_code === '99999999') return no(400, 'invalid item_class_code');
      const item = { ...body, id: 'item_' + ++n, stock_quantity: 0, status: 'PENDING', polls: 0, ...(body.item_type_code === '3' ? { quantity_unit_code: 'NO' } : {}) };
      items.set(item.id, item); return reply(201, show(item));
    }
    const itemId = /^\/items\/([^/]+)$/.exec(path)?.[1];
    if (itemId) {
      const item = items.get(itemId); if (!item) return no(404, 'item not found');
      if (method === 'PUT') { if (body.item_name) item.item_name = body.item_name; if (body.vat_category_code) item.vat_category_code = body.vat_category_code; }
      else if (item.status === 'PENDING' && ++item.polls > 0) item.status = 'COMPLETED';
      return reply(200, show(item));
    }
    if (path === '/stock/adjust') {
      const item = items.get(body.item_id); if (!item) return no(404, 'item not found');
      item.stock_quantity = Math.round((item.stock_quantity + (body.action === 'ADD' ? 1 : -1) * body.quantity) * 1000) / 1000;
      return reply(200, { id: item.id, stock_quantity: item.stock_quantity });
    }
    const supplier = /^\/suppliers\/(.+)$/.exec(path)?.[1]; if (supplier) return suppliers.has(supplier) ? reply(200, suppliers.get(supplier)) : no(404, 'supplier not found');
    const [, list, billId, act] = /^\/(purchases|imports)(?:\/([^/]+))?(?:\/([^/]+))?$/.exec(path) ?? [];
    if (list) {
      const rows = list === 'purchases' ? purchases : imports; if (!billId) return page(rows, url);
      const bill = rows.find(row => row.id === billId), key = list === 'purchases' ? 'purchase_status_code' : 'import_item_status_code', codes = list === 'purchases' ? ['01', '02', '04'] : ['2', '3', '4'];
      if (!bill || (!act && list === 'imports')) return no(404, 'not found'); if (!act) return reply(200, bill);
      if (act === 'review') { if (bill[key] !== codes[0]) return no(409, list.slice(0, -1) + ' already reviewed'); bill[key] = body.reject ? codes[2] : codes[1]; bill.said = body.comment ?? body.remarks; return reply(200, bill); }
      if (bill[key] !== codes[1]) return no(412, 'not approved');
      const links = act === 'link' ? [{ line: bill, ...body }] : body.items.map(link => ({ line: bill.item_list.find(line => line.id === link.purchase_item_id), ...link }));
      for (const { line, item_id, quantity = 0 } of links) {
        const item = items.get(item_id); if (item?.status !== 'COMPLETED') return no(412, 'item has not synced to ZRA');
        if (line.item_id) continue; line.item_id = item_id; line.approved_quantity = quantity; item.stock_quantity = Math.round((item.stock_quantity + quantity) * 1000) / 1000;
      }
      return reply(200, bill);
    }
    if (path === '/sales' && method === 'GET') return page(sales, url);
    if (path === '/sales') {
      if (body.customer_tpin !== undefined && !/^\d{10}$/.test(body.customer_tpin)) return no(400, 'customer tin invalid customer tax identification number');
      if (new Set(body.items.map(line => line.item_id)).size !== body.items.length) return no(400, 'item_id duplicate item found in request');
      for (const line of body.items) {
        if (!line.unit_price || !line.total_amount) return no(400, 'invalid request data');
        if (round(line.quantity * line.unit_price - line.discount_amount) !== round(line.total_amount)) return no(400, 'total amount must be equal to quantity times unit price minus discount amount');
        const item = items.get(line.item_id); if (item?.status !== 'COMPLETED') return no(412, 'cannot create sale with item that has not synced to ZRA');
        if (item.item_type_code !== '3' && item.stock_quantity < line.quantity) return no(412, 'not enough stock for item', { item_id: item.id });
      }
      if (sales.some(sale => sale.trader_invoice_number === body.trader_invoice_number)) return no(409, 'trader_invoice_number has already been used');
      let vat = 0, taxable = 0;
      for (const line of body.items) {
        const item = items.get(line.item_id), rate = vatRate[item.vat_category_code];
        if (item.item_type_code !== '3') item.stock_quantity = Math.round((item.stock_quantity - line.quantity) * 1000) / 1000;
        taxable += round(line.total_amount * 100 / (100 + rate)); vat += round(line.total_amount - round(line.total_amount * 100 / (100 + rate)));
      }
      const sale = { ...body, id: 'sale_' + ++n, status: 'PENDING', created_at: clock().toISOString(), item_list: body.items.map(line => ({ ...line })), sales_tax_summary: { taxable_amount_vat: round(taxable), tax_amount_vat: round(vat) } };
      sales.push(sale); return reply(201, show(sale));
    }
    const sale = sales.find(row => '/sales/' + row.id === path);
    if (!sale) return no(404, 'sale not found');
    if (sale.status === 'PENDING' && state.zra !== 'PENDING') Object.assign(sale, state.zra === 'FAILED' ? { status: 'FAILED' } : { status: 'COMPLETED', receipt_number: 15000 + ++n, receipt_signature: 'SIG' + n, internal_data: 'INT' + n, receipt_url: 'https://sandboxportal.zra.org.zm/indexInvoiceData?Data=' + n });
    return reply(200, show(sale));
  }
  state.fetcher = async (input, init = {}) => {
    const url = new URL(input), method = init.method ?? 'GET', path = url.pathname.replace('/zm/v1', ''), body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, path, body });
    const at = faults.findIndex(fault => fault.method === method && fault.path === path), fault = at >= 0 ? faults.splice(at, 1)[0] : null;
    if (fault?.kind === 'UNREACHABLE') throw new TypeError('fetch failed');
    if (fault?.kind === 'STATUS') return no(fault.status, 'temporary');
    if (init.headers['x-api-key'] !== state.key) return no(401, 'bad credentials');
    const result = answer(method, path, url, body);
    if (fault?.kind === 'REPLY_LOST') throw new TypeError('terminated');
    return result;
  };
  /** A supplier registers a sale to us with ZRA, or customs records goods we brought in. */
  state.bill = (lines, extra = {}) => {
    const { supplier = 'Sun Traders Limited', ...rest } = extra; suppliers.set('supplier_' + supplier.length, { id: 'supplier_' + supplier.length, supplier_name: supplier, supplier_tpin: '1000000009' });
    const bill = { id: 'purchase_' + ++n, receipt_type_code: 'P', purchase_date: clock().toISOString().slice(0, 10).replaceAll('-', ''), supplier_id: 'supplier_' + supplier.length, supplier_invoice_number: n, status: 'COMPLETED', purchase_status_code: '01',
      item_list: lines.map(([name, quantity, total, tax = Math.round(total * 1600 / 116) / 100]) => ({ id: 'purchaseitem_' + ++n, item_name: name, quantity, unit_price: total / quantity, total_amount: total, vat_tax_amount: tax, item_class_code: '32111701', item_id: '' })), ...rest };
    purchases.push(bill); return bill;
  };
  state.entry = (name, quantity, extra = {}) => { const entry = { id: 'import_' + ++n, declaration_date: clock().toISOString(), declaration_number: 'C' + n, item_sequence: 1, item_name: name, origin_nation_code: 'CN', quantity, quantity_unit_code: 'U', supplier_name: 'Shenzhen Solar Co', invoice_foreign_currency_amount: quantity * 40, invoice_foreign_currency_code: 'USD', import_item_status_code: '2', item_id: '', ...extra }; imports.push(entry); return entry; };
  return state;
}
