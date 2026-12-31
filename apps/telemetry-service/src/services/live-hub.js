import { liveChannel } from './live-service.js';

export class LiveHub {
  constructor(subscriber, logger) {
    this.subscriber = subscriber;
    this.logger = logger;
    this.socketsByChannel = new Map();
  }

  async subscribe(socket, device) {
    const channel = liveChannel(device.plantId, device.deviceId);
    const sockets = this.socketsByChannel.get(channel) ?? new Set();

    if (!this.socketsByChannel.has(channel)) {
      await this.subscriber.subscribe(channel, (serialized) => {
        for (const connectedSocket of this.socketsByChannel.get(channel) ?? []) {
          if (connectedSocket.readyState === 1) connectedSocket.send(serialized);
        }
      });
      this.socketsByChannel.set(channel, sockets);
    }

    sockets.add(socket);
    return async () => {
      sockets.delete(socket);
      if (sockets.size === 0) {
        this.socketsByChannel.delete(channel);
        await this.subscriber.unsubscribe(channel);
      }
    };
  }
}
