import React, { useEffect, useState, useRef, useId } from 'react';
import { createPortal } from 'react-dom';
import { X, AlertTriangle } from 'lucide-react';

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  maxWidth?: 'sm' | 'md' | 'lg' | 'xl' | '2xl' | '4xl' | '5xl' | '6xl';
  closeOnBackdropClick?: boolean;
  hasUnsavedChanges?: boolean;
  fullScreenOnMobile?: boolean;
  footer?: React.ReactNode;
}

export const Modal: React.FC<ModalProps> = ({
  isOpen,
  onClose,
  title,
  subtitle,
  children,
  maxWidth = 'lg',
  closeOnBackdropClick = false,
  hasUnsavedChanges = false,
  fullScreenOnMobile = false,
  footer,
}) => {
  const titleId = useId();
  const overlayRef = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState(false);
  const [showConfirmClose, setShowConfirmClose] = useState(false);
  const scrollPositionRef = useRef<number>(0);
  const modalBoxRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setMounted(true);
    return () => setMounted(false);
  }, []);

  const handleRequestClose = () => {
    if (hasUnsavedChanges) {
      setShowConfirmClose(true);
    } else {
      onClose();
    }
  };

  const requestCloseRef = useRef(handleRequestClose);
  useEffect(() => {
    requestCloseRef.current = handleRequestClose;
  });

  // Background Scroll Locking, Scroll Position Restoration, and Auto-focus
  useEffect(() => {
    if (!isOpen) return;

    const opener = document.activeElement instanceof window.HTMLElement ? document.activeElement : null;

    // 1. Record current scroll position before locking
    scrollPositionRef.current = window.scrollY || document.documentElement.scrollTop || 0;

    // 2. Lock body scroll and compensate for scrollbar width to prevent layout shift
    const originalBodyOverflow = document.body.style.overflow;
    const originalHtmlOverflow = document.documentElement.style.overflow;
    const originalPaddingRight = document.body.style.paddingRight;

    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;
    if (scrollbarWidth > 0) {
      document.body.style.paddingRight = `${scrollbarWidth}px`;
    }
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';

    // 3. Reset internal modal scroll position to top
    if (contentRef.current) {
      contentRef.current.scrollTop = 0;
    }

    // 4. Auto-focus first input / select / textarea in the form
    const focusTimer = setTimeout(() => {
      if (fullScreenOnMobile && window.matchMedia?.('(pointer: coarse)').matches) {
        modalBoxRef.current?.focus({ preventScroll: true });
        return;
      }
      if (modalBoxRef.current) {
        const firstInput = modalBoxRef.current.querySelector<HTMLElement>(
          'input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled])'
        );
        if (firstInput) {
          firstInput.focus({ preventScroll: true });
        }
      }
    }, 60);

    // 5. Escape key handling
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented ||
        overlayRef.current !== Array.from(document.querySelectorAll('[data-common-modal]')).at(-1)) return;
      if (event.key === 'Escape') {
        requestCloseRef.current();
      }
      if (event.key === 'Tab' && fullScreenOnMobile && modalBoxRef.current) {
        const controls = Array.from(modalBoxRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled])'
        )).filter(control => control.getClientRects().length > 0);
        const next = event.shiftKey ? controls.at(-1) : controls[0];
        const edge = event.shiftKey ? controls[0] : controls.at(-1);
        if (next && (document.activeElement === edge || !controls.includes(document.activeElement as HTMLElement))) {
          event.preventDefault();
          next.focus();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      clearTimeout(focusTimer);
      if (fullScreenOnMobile) opener?.focus({ preventScroll: true });
      window.removeEventListener('keydown', handleKeyDown);

      // Restore scroll lock
      document.body.style.overflow = originalBodyOverflow;
      document.documentElement.style.overflow = originalHtmlOverflow;
      document.body.style.paddingRight = originalPaddingRight;

      // Restore previous scroll position
      window.scrollTo({
        top: scrollPositionRef.current,
        behavior: 'instant' as ScrollBehavior
      });
    };
  }, [isOpen, fullScreenOnMobile]);

  useEffect(() => {
    const viewport = window.visualViewport;
    const overlay = overlayRef.current;
    if (!isOpen || !mounted || !fullScreenOnMobile || !viewport || !overlay) return;

    const resize = () => {
      overlay.style.setProperty('--modal-visible-height', viewport.height + 'px');
      overlay.style.setProperty('--modal-visible-top', viewport.offsetTop + 'px');
    };
    resize();
    viewport.addEventListener('resize', resize);
    viewport.addEventListener('scroll', resize);
    return () => {
      viewport.removeEventListener('resize', resize);
      viewport.removeEventListener('scroll', resize);
    };
  }, [isOpen, mounted, fullScreenOnMobile]);

  if (!isOpen || !mounted) return null;

  const maxWidthMap = {
    sm: 'max-w-sm',
    md: 'max-w-md',
    lg: 'max-w-lg',
    xl: 'max-w-xl',
    '2xl': 'max-w-2xl',
    '4xl': 'max-w-4xl',
    '5xl': 'max-w-5xl',
    '6xl': 'max-w-6xl'
  };

  const desktopMaxWidth = {
    sm: 'lg:max-w-sm', md: 'lg:max-w-md', lg: 'lg:max-w-lg', xl: 'lg:max-w-xl',
    '2xl': 'lg:max-w-2xl', '4xl': 'lg:max-w-4xl', '5xl': 'lg:max-w-5xl', '6xl': 'lg:max-w-6xl',
  };

  const modalNode = (
    <div
      ref={overlayRef}
      data-common-modal
      className={'fixed inset-0 z-[99999] flex items-center justify-center select-none overflow-hidden ' +
        (fullScreenOnMobile ? 'max-lg:top-[var(--modal-visible-top,0px)] max-lg:bottom-auto max-lg:h-[var(--modal-visible-height,100dvh)] lg:p-6' : 'p-2 sm:p-4 md:p-6')}
      dir="rtl"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
    >
      {/* Darkened Backdrop */}
      <div
        className="fixed inset-0 bg-black/80 backdrop-blur-xs transition-opacity animate-fade-in"
        onClick={() => {
          if (closeOnBackdropClick) {
            handleRequestClose();
          }
        }}
      />

      {/* Centered Modal Box (Fully isolated from parent container transforms) */}
      <div
        ref={modalBoxRef}
        tabIndex={fullScreenOnMobile ? -1 : undefined}
        className={`relative w-full bg-white dark:bg-[#18181B] border-gray-200 dark:border-[#27272A] shadow-2xl overflow-hidden z-10 animate-scale-up flex flex-col select-text outline-none ${
          fullScreenOnMobile ? `h-full lg:h-auto lg:max-h-[88dvh] lg:rounded-2xl lg:border max-w-none ${desktopMaxWidth[maxWidth]}`
            : `${maxWidthMap[maxWidth]} border rounded-2xl my-auto max-h-[90dvh] sm:max-h-[88dvh]`
        }`}
      >
        {/* Fixed Header */}
        <div className="flex items-center justify-between gap-2 px-4 sm:px-5 py-3 sm:py-3.5 border-b border-gray-100 dark:border-[#27272A] bg-gray-50/80 dark:bg-[#141417] shrink-0">
          <div className="min-w-0 flex-1">
            <h3 id={titleId} className="text-sm font-bold text-gray-900 dark:text-zinc-100 break-words">{title}</h3>
            {subtitle && <p className="text-xs text-zinc-500 mt-0.5 break-words">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={handleRequestClose}
            className="grid min-h-11 min-w-11 place-items-center rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-gray-200 dark:hover:bg-zinc-800 transition-colors cursor-pointer shrink-0"
            title="إغلاق (Esc)"
            aria-label="إغلاق"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content Body */}
        <div ref={contentRef} className="min-h-0 min-w-0 p-3 sm:p-5 overflow-y-auto flex-1 overscroll-contain">
          {children}
        </div>

        {footer && <div className="shrink-0 border-t border-gray-200 bg-white dark:border-[#27272A] dark:bg-[#18181B]">{footer}</div>}

        {/* Unsaved Changes Confirmation Overlay inside Modal */}
        {showConfirmClose && (
          <div className="absolute inset-0 bg-black/80 backdrop-blur-xs z-30 flex items-center justify-center p-4 animate-fade-in text-right">
            <div className="bg-white dark:bg-[#1C1C20] border border-gray-200 dark:border-[#2E2E33] p-5 rounded-2xl max-w-sm w-full space-y-4 shadow-2xl">
              <div className="flex items-center gap-2.5 text-amber-500 font-bold text-sm">
                <AlertTriangle className="w-5 h-5 shrink-0" />
                <span>هل تريد إلغاء وإغلاق النافذة؟</span>
              </div>
              <p className="text-xs text-zinc-600 dark:text-zinc-300 leading-relaxed">
                توجد بيانات قد تكون أدخلتها، إغلاق النافذة سيؤدي إلى فقدان التغييرات غير المحفوظة.
              </p>
              <div className="flex items-center justify-end gap-2 pt-2 border-t border-gray-100 dark:border-[#27272A]">
                <button
                  type="button"
                  onClick={() => setShowConfirmClose(false)}
                  className="px-3.5 py-1.5 rounded-xl border border-gray-200 dark:border-[#27272A] text-zinc-400 hover:text-zinc-200 text-xs font-bold transition-all cursor-pointer"
                >
                  متابعة الإدخال
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowConfirmClose(false);
                    onClose();
                  }}
                  className="px-3.5 py-1.5 rounded-xl bg-rose-500 hover:bg-rose-600 text-white text-xs font-bold transition-all shadow-xs cursor-pointer"
                >
                  نعم، إغلاق وإلغاء
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );

  return createPortal(modalNode, document.body);
};

