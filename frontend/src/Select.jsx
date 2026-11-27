import { useEffect, useRef, useState } from 'react';

// Select próprio (no lugar do <select> nativo, que no navegador ignora as cores do tema e fica ilegível): botão + lista que seguem as
// variáveis --md-* do tema. Teclado: setas, Home/End, Enter/Espaço escolhem, Esc fecha. options: [{ value, label }].
export default function Select({ value, options, onChange, ariaLabel, disabled = false }) {
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const root = useRef(null);
  const idx = Math.max(0, options.findIndex((o) => o.value === value));
  const cur = options[idx];

  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => { if (!root.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('touchstart', away);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('touchstart', away); };
  }, [open]);

  const show = () => { setHi(idx); setOpen(true); };
  const choose = (i) => {
    setOpen(false);
    if (options[i] && options[i].value !== value) onChange(options[i].value);
    root.current?.querySelector('.sel-btn')?.focus();
  };
  const key = (e) => {
    if (disabled) return;
    if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); setOpen(false); return; } // não fecha a janela que contém o select
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); show(); }
      return;
    }
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => (h + 1) % options.length); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => (h - 1 + options.length) % options.length); }
    else if (e.key === 'Home') { e.preventDefault(); setHi(0); }
    else if (e.key === 'End') { e.preventDefault(); setHi(options.length - 1); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(hi); }
    else if (e.key === 'Tab') setOpen(false);
  };

  return (
    <div className="sel" ref={root}>
      <button type="button" className="sel-btn" aria-haspopup="listbox" aria-expanded={open} aria-label={ariaLabel} disabled={disabled} onClick={() => (open ? setOpen(false) : show())} onKeyDown={key}>
        <span>{cur?.label}</span><span className="sel-caret" aria-hidden="true">▾</span>
      </button>
      {open && (
        <ul className="sel-list" role="listbox">
          {options.map((o, i) => (
            <li
              key={o.value} role="option" aria-selected={o.value === value} className={i === hi ? 'hi' : ''}
              onMouseEnter={() => setHi(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => choose(i)}
            >{o.label}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
