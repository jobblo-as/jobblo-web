import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { getChatSocket } from '../services/chatSocket.service';
import { useAuthStore } from '../store/authStore';
import { queryKeys } from '../queryKeys';
import { ORDER_LIFECYCLE_EVENTS, orderIdFrom } from '../constants/orderEvents';

/**
 * Keeps open order screens in step with the server, as the website's useOrderApprovalSocket
 * does. The app listened to no order event at all: a customer on the checkout or approval
 * screen, or a provider on their order, saw a change only after a refetch or a return to the
 * foreground. Mounted once in the root layout, on the existing chat socket.
 */
export function OrderRealtime() {
  const userId = useAuthStore((s) =>
    s.user && typeof s.user._id === 'string' ? s.user._id : null
  );
  const qc = useQueryClient();

  useEffect(() => {
    if (!userId) return;
    const socket = getChatSocket();

    const refresh = (payload: unknown) => {
      const orderId = orderIdFrom(payload);
      // One order's screens: scoped when the payload names it, every order's otherwise.
      if (orderId) {
        qc.invalidateQueries({ queryKey: queryKeys.safepay.checkout(orderId) });
        qc.invalidateQueries({ queryKey: queryKeys.providerOrders.detail(orderId) });
        qc.invalidateQueries({ queryKey: queryKeys.providerOrders.reviews(orderId) });
        qc.invalidateQueries({ queryKey: queryKeys.disputes.byOrder(orderId) });
      } else {
        qc.invalidateQueries({ queryKey: ['safepay', 'checkout'] });
        qc.invalidateQueries({ queryKey: queryKeys.providerOrders.all });
        qc.invalidateQueries({ queryKey: ['disputes'] });
      }
      // Lists that show an order's state, whichever order moved.
      qc.invalidateQueries({ queryKey: ['applicants'] });
      qc.invalidateQueries({ queryKey: ['applications'] });
      qc.invalidateQueries({ queryKey: queryKeys.jobs.mine });
      qc.invalidateQueries({ queryKey: queryKeys.safepay.history });
      qc.invalidateQueries({ queryKey: queryKeys.chats.all });
    };

    // The socket is closed in the background (chatSocket.service), so events sent meanwhile
    // are lost; every (re)connect refreshes all order screens once to catch up.
    const catchUp = () => refresh(undefined);

    for (const event of ORDER_LIFECYCLE_EVENTS) socket.on(event, refresh);
    socket.on('connect', catchUp);
    return () => {
      for (const event of ORDER_LIFECYCLE_EVENTS) socket.off(event, refresh);
      socket.off('connect', catchUp);
    };
  }, [userId, qc]);

  return null;
}
