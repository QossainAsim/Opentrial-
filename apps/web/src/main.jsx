import React from 'react';
import { createRoot } from 'react-dom/client';
import { DispatchDesk } from './dispatch/DispatchDesk.jsx';
import './dispatch/desk.css';

createRoot(document.getElementById('root')).render(<DispatchDesk />);
