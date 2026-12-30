import React from 'react';
import { createRoot } from 'react-dom/client';
import { DispatchDesk } from './dispatch/DispatchDesk.jsx';
import { TrackingWorkspace } from './orders/TrackingWorkspace.jsx';
import { CustomerSalesApp } from './customer-sales/CustomerSalesApp.jsx';
import './dispatch/desk.css';

const tracking = /^\/track\/([^/]+)\/?$/.exec(window.location.pathname);
const customerSales = /^\/(?:signin|customer|sales)\/?$/.test(window.location.pathname);
if (tracking) document.title = 'Order tracking · OrderTrail';
if (customerSales) document.title = 'Customer and sales · OrderTrail';
createRoot(document.getElementById('root')).render(
  customerSales ? <CustomerSalesApp /> : tracking ? <TrackingWorkspace orderId={tracking[1]}
    onBack={() => window.location.assign('/customer')} onSignIn={() => window.location.assign('/signin')} /> : <DispatchDesk />,
);
