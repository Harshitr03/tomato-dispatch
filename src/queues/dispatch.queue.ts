export type DispatchJobData = { order_id?: string; request_id?: string };

/** Hands orders to whatever runs DispatchService.dispatchOrder. Delivering an order twice is safe. */
export interface DispatchQueue {
  enqueue(orderId: string): Promise<void>;
  enqueueAfter(orderId: string, delayMs: number): Promise<void>;
  close(): Promise<void>;
}
