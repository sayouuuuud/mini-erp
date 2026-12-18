import React from 'react';
import { Modal } from '../common/Modal';
import { Badge } from '../common/Badge';
import { AlertTriangle, ShieldAlert } from 'lucide-react';
import type { ResolvedAuditEntityDetail } from '../../services/financial/auditEntityDetails';

interface AuditEntityDetailModalProps {
  detail: ResolvedAuditEntityDetail | null;
  onClose: () => void;
}

export const AuditEntityDetailModal: React.FC<AuditEntityDetailModalProps> = ({ detail, onClose }) => {
  if (!detail) return null;

  return (
    <Modal
      isOpen={Boolean(detail)}
      onClose={onClose}
      title={detail.title}
      subtitle={detail.subtitle}
      maxWidth="lg"
    >
      <div className="space-y-3 text-right text-xs" dir="rtl">
        {detail.status === 'forbidden' ? (
          <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-300 flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            <span>{detail.message}</span>
          </div>
        ) : detail.status === 'not_found' ? (
          <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-300 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{detail.message}</span>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <Badge variant="info" size="sm">
                {detail.entityType}
              </Badge>
              <span className="font-mono text-[11px] text-zinc-500">ID: {detail.entityId}</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
              {detail.fields.map(item => (
                <div
                  key={item.label}
                  className="p-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800"
                >
                  <span className="text-[10px] text-zinc-500 block">{item.label}</span>
                  <strong className="text-xs font-mono text-zinc-900 dark:text-zinc-100 block mt-0.5 break-all">
                    {item.value}
                  </strong>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
};
