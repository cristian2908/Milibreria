import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useI18n } from '../i18n.jsx';
import LoginScreen from './LoginScreen.jsx';
import { EVENTO_VENCIDA, getToken, setToken, yoApi } from './session.js';

const SOURCE = import.meta.env.VITE_SOURCE || 'demo';
const AuthCtx = createContext(null);

/** Usuario con sesión iniciada ({ usuario, salir, setUsuario }), o null fuera del modo API. */
export function useAuth() {
  return useContext(AuthCtx);
}

/** En el modo API exige iniciar sesión antes de mostrar la app. En demo y en Claude no hace nada. */
export default function AuthGate({ children }) {
  if (SOURCE !== 'api') return children;
  return <Puerta>{children}</Puerta>;
}

function Puerta({ children }) {
  const { t } = useI18n();
  const [estado, setEstado] = useState(() => (getToken() ? 'revisando' : 'fuera')); // revisando | fuera | dentro
  const [usuario, setUsuario] = useState(null);
  const [aviso, setAviso] = useState('');

  useEffect(() => {
    if (estado !== 'revisando') return;
    yoApi()
      .then((r) => { setUsuario(r.usuario); setEstado('dentro'); })
      .catch((e) => {
        if (e.status === 401) setToken('');
        setAviso(e.status === 401 ? 'auth.expired' : 'auth.offline');
        setEstado('fuera');
      });
  }, [estado]);

  useEffect(() => {
    const vencio = () => { setToken(''); setUsuario(null); setAviso('auth.expired'); setEstado('fuera'); };
    window.addEventListener(EVENTO_VENCIDA, vencio);
    return () => window.removeEventListener(EVENTO_VENCIDA, vencio);
  }, []);

  const entrar = useCallback((token, u) => {
    setToken(token); setUsuario(u); setAviso(''); setEstado('dentro');
  }, []);
  const salir = useCallback(() => {
    setToken(''); setUsuario(null); setAviso('auth.loggedOut'); setEstado('fuera');
  }, []);
  const valor = useMemo(() => ({ usuario, salir, setUsuario }), [usuario, salir]);

  if (estado === 'revisando') return <div className="auth-checking" role="status">{t('auth.checking')}</div>;
  if (estado === 'fuera') return <LoginScreen aviso={aviso} onEntrar={entrar} />;
  return <AuthCtx.Provider value={valor}>{children}</AuthCtx.Provider>;
}
