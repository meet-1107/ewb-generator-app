import React from 'react';
import OrderList from '@/components/OrderList';

/** Customer orders as a page of its own: from iOS's More page, and from a notification. */
export default function MyOrdersScreen() {
  return <OrderList />;
}
