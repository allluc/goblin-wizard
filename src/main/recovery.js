'use strict';
// What to tell the user at startup when a data file is damaged, and what each answer does.
// Nothing on disk changes until they choose, and quitting changes nothing at all.

// stores: { store, invoices, sales }. Returns null when every file is fine, else { message, detail, buttons, actions }
// (actions[i] is what buttons[i] does: 'restore', 'continue' or 'quit').
function recoveryPrompt({ store, invoices, sales }, snapshot, formatDate = (iso) => new Date(iso).toLocaleString()) {
  const detail = [], what = [];
  if (store.damaged) {
    what.push('inventory');
    detail.push(snapshot
      ? `Inventory: your newest snapshot is from ${formatDate(snapshot.meta.createdAt)} ("${snapshot.meta.label}", ${snapshot.meta.copies.toLocaleString()} cards). Changes made after it are not in it. You will need to enter your settings and Mana Pool token again.`
      : 'Inventory: there is no snapshot to restore, so it would start empty.');
  }
  if (invoices.damaged) {
    what.push('invoices');
    detail.push(`Invoices: the list would start empty, and the next invoice would be number ${invoices.data.nextNumber}. Keep the damaged file for your tax records.`);
  }
  if (sales.damaged) {
    what.push('sales history');
    detail.push('Sales history: it would start empty. Sync on the Sales tab downloads it from Mana Pool again.');
  }
  if (!what.length) return null;
  detail.push('If you continue, each damaged file is kept under a new name in the app\'s data folder. If you quit, nothing is changed.');
  const choices = store.damaged && snapshot
    ? [['restore', 'Restore snapshot'], ['continue', 'Start empty'], ['quit', 'Quit']]
    : [['continue', 'Continue'], ['quit', 'Quit']];
  return {
    message: `Goblin Wizard could not read your ${what.join(' and ')}.`,
    detail: detail.join('\n\n'), actions: choices.map((c) => c[0]), buttons: choices.map((c) => c[1]),
  };
}

// Applies 'restore' or 'continue': moves each damaged file aside and writes its replacement. Returns the kept files.
function recover({ store, invoices, sales }, snapshot, action) {
  if (action === 'restore') { store.data.cards = snapshot.cards; store.data.appliedOrders = snapshot.appliedOrders; }
  const broken = [store, invoices, sales].filter((s) => s.damaged);
  for (const s of broken) s.save();
  return broken.map((s) => s.keptAs).filter(Boolean);
}

module.exports = { recoveryPrompt, recover };
