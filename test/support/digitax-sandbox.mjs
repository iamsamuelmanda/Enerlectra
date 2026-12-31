/**
 * DigiTax's test system in memory. Every rule here was seen on the real one on 31 December 2026:
 * numbers are used once, goods come off its count the moment a sale is accepted, items need a moment to reach ZRA,
 * a class can never be changed, and the same item cannot be on two lines. `faults` makes the network misbehave.
 */
export function digitaxSandbox({ test = true, account = 'zrabranch_ci' } = {}) {
  const items = new Map(), sales = [], faults = [], calls = [];
  let n = 0, clock = () => new Date();
  const state = { items, sales, faults, calls, key: 'ci-digitax-test-key', test, account, zra: 'COMPLETED', setClock: next => { clock = next; } };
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
  return state;
}
