import { useEffect, useState } from 'react';

type Health = { status: string; routing: string; weather: string };

export function App() {
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/health')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(setHealth, (e: Error) => setError(e.message));
  }, []);

  return (
    <main>
      <h1>Waypoint</h1>
      <p>{error ? `API unreachable: ${error}` : health ? `API ${health.status} · routing ${health.routing} · weather ${health.weather}` : 'Connecting…'}</p>
    </main>
  );
}
