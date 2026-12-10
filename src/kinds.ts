// The four transports that are compared. Kept apart from the servers so the page can import it.
export type Kind = 'grpc' | 'ws-proto' | 'ws-json' | 'rest-json';

export const KINDS: { id: Kind; name: string; how: string }[] = [
  { id: 'grpc', name: 'gRPC', how: 'protobuf over HTTP/2, one stream each way' },
  { id: 'ws-proto', name: 'WebSocket + protobuf', how: 'the same protobuf messages in binary frames' },
  { id: 'ws-json', name: 'WebSocket + JSON', how: 'the messages as JSON text frames' },
  { id: 'rest-json', name: 'REST + JSON', how: 'HTTP/1.1 keep-alive; a GET and a POST every tick' },
];
