import { useEffect, useState } from 'react';

/** Pantalla táctil como entrada principal (celular o tableta). */
export const TACTIL = '(pointer: coarse)';
/** Celular acostado: poco alto disponible. */
export const BAJITA = '(max-height: 500px) and (orientation: landscape)';

/** true mientras se cumpla la consulta CSS; se actualiza al girar o cambiar de tamaño. */
export function useMedia(consulta) {
  const [si, setSi] = useState(() => typeof matchMedia !== 'undefined' && matchMedia(consulta).matches);
  useEffect(() => {
    if (typeof matchMedia === 'undefined') return undefined;
    const mq = matchMedia(consulta);
    const on = () => setSi(mq.matches);
    on();
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, [consulta]);
  return si;
}
