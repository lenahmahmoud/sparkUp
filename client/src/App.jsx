import { useEffect, useState } from 'react';

export default function App() {
  const [status, setStatus] = useState('checking');

  useEffect(() => {
    let active = true;

    fetch('/api/health')
      .then((response) => (response.ok ? response.json() : Promise.reject()))
      .then((body) => {
        if (active) setStatus(body.data.status);
      })
      .catch(() => {
        if (active) setStatus('unavailable');
      });

    return () => {
      active = false;
    };
  }, []);

  return (
    <main className="app">
      <h1>SparkUp</h1>
      <p>API status: {status}</p>
    </main>
  );
}
