import React, { useState } from 'react';
import Fixtures from './Fixtures';
import Stats from './Stats';

const TABS = [
  { label: 'Fixtures', key: 'fixtures' },
  { label: 'Stats', key: 'stats' },
];

const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<string>(TABS[0].key);

  return (
    <div>
      <nav style={{ display: 'flex', gap: '1rem', marginBottom: '1rem' }}>
        {TABS.map(tab => (
          <button
            key={tab.key}
            onClick={() => setActiveTab(tab.key)}
            style={{
              padding: '0.5rem 1rem',
              borderBottom: activeTab === tab.key ? '2px solid blue' : 'none',
              background: 'none',
              border: 'none',
              cursor: 'pointer',
              fontWeight: activeTab === tab.key ? 'bold' : 'normal',
            }}
          >
            {tab.label}
          </button>
        ))}
      </nav>
      <div>
        {activeTab === 'fixtures' && <><Fixtures /></>}
        {activeTab === 'stats' && <Stats />}
      </div>
    </div>
  );
};

export default App;