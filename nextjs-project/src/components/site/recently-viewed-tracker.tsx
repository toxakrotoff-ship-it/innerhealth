'use client';

import { logAnalyticsEvent } from '@/lib/analytics/analytics-client';
import { useEffect, useRef } from 'react';
import { pushRecentlyViewedId } from '@/lib/browser-product-lists';

interface RecentlyViewedTrackerProps {
  productId: string;
  price: number;
  availability: 'available' | 'preorder' | 'unavailable';
}

export function RecentlyViewedTracker({ productId, price, availability }: RecentlyViewedTrackerProps) {
  const last = useRef('');
  useEffect(() => {
    const snapshot = JSON.stringify([productId, price, availability]);
    if (last.current === snapshot) return;
    last.current = snapshot;
    logAnalyticsEvent({ type: 'PRODUCT_VIEW', path: location.pathname, meta: { productId, price, availability } });
  }, [productId, price, availability]);

  useEffect(() => {
    pushRecentlyViewedId(productId);
  }, [productId]);

  return null;
}
