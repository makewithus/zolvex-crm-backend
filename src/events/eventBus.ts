import { EventEmitter } from 'events';

class EventBus {
  private emitter: EventEmitter;

  constructor() {
    this.emitter = new EventEmitter();
  }

  /**
   * Publishes an event to the EventBus.
   * @param eventName The name of the event (e.g., 'Booking.Created')
   * @param payload The data associated with the event
   */
  public publish<T = any>(eventName: string, payload: T): void {
    // We log the event publication for debugging in dev
    // In production, this can be swapped to push to Redis/Kafka
    this.emitter.emit(eventName, payload);
  }

  /**
   * Publishes an event to the EventBus and awaits all registered async listeners sequentially.
   * Individual listener errors are caught by the subscribe wrapper so one failing listener
   * never prevents others from executing.
   */
  public async publishAsync<T = any>(eventName: string, payload: T): Promise<void> {
    const listeners = this.emitter.rawListeners(eventName) as Array<(payload: T) => any>;
    for (const listener of listeners) {
      await listener(payload);
    }
  }

  /**
   * Subscribes to an event on the EventBus.
   * @param eventName The name of the event to listen for
   * @param listener The callback to execute when the event occurs
   */
  public subscribe<T = any>(eventName: string, listener: (payload: T) => void | Promise<void>): void {
    this.emitter.on(eventName, async (payload: T) => {
      try {
        await listener(payload);
      } catch (error) {
        // We catch all errors in event listeners so they NEVER crash the main event loop
        console.error(`[EventBus] Error in listener for event '${eventName}':`, error);
      }
    });
  }

  /**
   * Removes a subscription from the EventBus.
   * @param eventName The name of the event
   * @param listener The callback to remove
   */
  public unsubscribe(eventName: string, listener: (...args: any[]) => void): void {
    this.emitter.removeListener(eventName, listener);
  }
}

// Export a singleton instance
export const eventBus = new EventBus();
