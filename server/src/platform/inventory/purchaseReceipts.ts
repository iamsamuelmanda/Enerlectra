// A deterministic model for partial receipt and inspection. Persistence, identity
// and permissions belong to the application boundary that calls these operations.
type Receipt = Readonly<{
  id: string;
  quantity: number;
  accepted: number | null;
  inspectionRef: string | null;
}>;
export type PurchaseLine = Readonly<{
  id: string;
  ordered: number;
  receipts: readonly Receipt[];
}>;

function count(n: number, min: number): boolean {
  return Number.isSafeInteger(n) && n >= min;
}

export function openPurchaseLine(id: string, ordered: number): PurchaseLine {
  if (!id.trim() || !count(ordered, 1)) throw new Error('A purchase line needs an ID and positive quantity');
  return { id, ordered, receipts: [] };
}

export function purchasePosition(line: PurchaseLine) {
  let accepted = 0, awaitingInspection = 0, rejected = 0;
  for (const receipt of line.receipts) {
    if (receipt.accepted === null) awaitingInspection += receipt.quantity;
    else {
      accepted += receipt.accepted;
      rejected += receipt.quantity - receipt.accepted;
    }
  }
  return {
    accepted, awaitingInspection, rejected,
    awaitingDelivery: line.ordered - accepted - awaitingInspection,
    outstanding: line.ordered - accepted,
    complete: accepted === line.ordered
  };
}

export function recordDelivery(line: PurchaseLine, id: string, quantity: number): PurchaseLine {
  if (!id.trim() || !count(quantity, 1)) throw new Error('A delivery needs a reference and positive quantity');
  const prior = line.receipts.find(r => r.id === id);
  if (prior) {
    if (prior.quantity !== quantity) throw new Error('Receipt reference already used for a different quantity');
    return line;
  }
  if (quantity > purchasePosition(line).awaitingDelivery) throw new Error('Delivery exceeds the quantity still expected');
  return { ...line, receipts: [...line.receipts, { id, quantity, accepted: null, inspectionRef: null }] };
}

export function recordReceiptInspection(line: PurchaseLine, receiptId: string, accepted: number, inspectionRef: string): PurchaseLine {
  const receipt = line.receipts.find(r => r.id === receiptId);
  if (!receipt) throw new Error('Delivery must be recorded first');
  if (!inspectionRef.trim() || !count(accepted, 0) || accepted > receipt.quantity) throw new Error('Inspection evidence and a valid accepted quantity are required');
  if (receipt.accepted !== null) {
    if (receipt.accepted !== accepted || receipt.inspectionRef !== inspectionRef) throw new Error('Inspection already recorded; review instead of overwriting it');
    return line;
  }
  if (line.receipts.some(r => r.inspectionRef === inspectionRef)) throw new Error('Inspection reference already used on another receipt');
  return {
    ...line,
    receipts: line.receipts.map(r => r.id === receiptId ? { ...r, accepted, inspectionRef } : r)
  };
}
