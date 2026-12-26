import React from 'react';
import { createRoot } from 'react-dom/client';
import { DispatchDesk } from './dispatch/DispatchDesk.jsx';
import { TrackingWorkspace } from './orders/TrackingWorkspace.jsx';
import './dispatch/desk.css';

const tracking = /^\/track\/([^/]+)\/?$/.exec(window.location.pathname);
if (tracking) document.title = 'Order tracking · OrderTrail';
createRoot(document.getElementById('root')).render(
  tracking ? <TrackingWorkspace orderId={tracking[1]} /> : <DispatchDesk />,
);
