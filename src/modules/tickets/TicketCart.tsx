import { Minus, Plus, Trash2 } from 'lucide-react';
import type { TicketItem } from '../../types/customer.types';

interface TicketCartProps {
  items: TicketItem[];
  maximumQuantity: (item: TicketItem) => number;
  onQuantityChange: (id: string, quantity: number) => void;
  onRemove: (id: string) => void;
}

const quantityButtonClass = 'grid size-11 shrink-0 place-items-center rounded-lg bg-gray-100 text-zinc-800 disabled:opacity-35 dark:bg-zinc-800 dark:text-zinc-200';

export function TicketCart({ items, maximumQuantity, onQuantityChange, onRemove }: TicketCartProps) {
  if (items.length === 0) {
    return <p className="rounded-xl border border-dashed border-gray-200 p-4 text-center text-zinc-500 dark:border-zinc-700">لسه مفيش باقات في التذكرة. اختار الباقة واكتب معرّف اللاعب واضغط «إضافة باقة».</p>;
  }

  return (
    <ul aria-label="الباقات المضافة" className="space-y-2">
      {items.map(item => {
        const max = maximumQuantity(item);
        const atLimit = item.quantity >= max;

        return (
          <li key={item.id} className="grid min-w-0 gap-2 rounded-xl border border-gray-200 p-3 dark:border-zinc-800 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
            <div className="min-w-0 space-y-1">
              <p className="break-words text-sm font-bold text-zinc-900 dark:text-zinc-100">{item.productName}</p>
              <p className="break-words text-zinc-500 dark:text-zinc-400">{item.gameName} · {item.sectionName || 'عام'}</p>
              <p className="flex flex-wrap gap-x-3 gap-y-1 text-zinc-600 dark:text-zinc-300">
                <span className="min-w-0">معرّف اللاعب <bdi className="font-mono break-all">{item.playerGameId}</bdi></span>
                <span>سعر الوحدة {item.unitPrice} ج.م</span>
              </p>
            </div>
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1" dir="ltr">
                <button type="button" className={quantityButtonClass} aria-label={'تقليل كمية ' + item.productName}
                  disabled={item.quantity <= 1} onClick={() => onQuantityChange(item.id, item.quantity - 1)}>
                  <Minus size={16} aria-hidden="true" />
                </button>
                <input type="number" min="1" max={max} step="1" inputMode="numeric" value={item.quantity}
                  aria-label={'كمية ' + item.productName} onChange={event => onQuantityChange(item.id, Number(event.target.value) || 1)}
                  className="h-11 w-12 rounded-lg border border-gray-200 bg-white px-1 text-center font-mono text-base dark:border-zinc-700 dark:bg-zinc-900 lg:text-xs" />
                <button type="button" className={quantityButtonClass} aria-label={'زيادة كمية ' + item.productName}
                  disabled={atLimit} onClick={() => onQuantityChange(item.id, item.quantity + 1)}>
                  <Plus size={16} aria-hidden="true" />
                </button>
              </div>
              <div className="flex items-center gap-1">
                <span className="font-mono font-bold text-orange-600 dark:text-orange-400">{item.totalPrice} ج.م</span>
                <button type="button" aria-label={'حذف ' + item.productName} onClick={() => onRemove(item.id)}
                  className="grid size-11 shrink-0 place-items-center rounded-lg text-rose-600 hover:bg-rose-500/10 dark:text-rose-400">
                  <Trash2 size={17} aria-hidden="true" />
                </button>
              </div>
              {atLimit && <p className="w-full text-xs text-amber-700 dark:text-amber-400">الكمية المتاحة {max}</p>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
