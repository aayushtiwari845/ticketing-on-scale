"""Republish a bounded batch from the dead-letter queue and acknowledge only confirmed publishes."""
import argparse
import os
import pika

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--limit", type=int, default=1)
    parser.add_argument("--port", type=int, default=5673)
    args = parser.parse_args()
    if not 1 <= args.limit <= 1000:
        parser.error("Expected --limit between 1 and 1000")
    creds = pika.PlainCredentials(os.environ.get("RABBIT_USER", "lastcall"),
                                  os.environ.get("RABBIT_PASSWORD", "lastcall-local"))
    connection = pika.BlockingConnection(pika.ConnectionParameters("127.0.0.1", args.port, credentials=creds,
        socket_timeout=5, blocked_connection_timeout=10))
    moved = 0
    try:
        read, write = connection.channel(), connection.channel()
        write.confirm_delivery()
        for _ in range(args.limit):
            delivery, properties, body = read.basic_get("lastcall.tickets.dead", auto_ack=False)
            if delivery is None:
                break
            write.basic_publish("lastcall.confirmed", "booking.confirmed.v1", body,
                pika.BasicProperties(content_type="application/json", delivery_mode=2,
                                     message_id=properties.message_id), mandatory=True)
            read.basic_ack(delivery.delivery_tag)
            moved += 1
    finally:
        connection.close()
    print(f"{moved} message(s) replayed")
