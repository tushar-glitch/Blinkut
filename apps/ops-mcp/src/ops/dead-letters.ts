import { randomUUID } from 'node:crypto';
import { deadLetterTopicOf } from '@blinkut/contracts';
import { KafkaJS } from '@confluentinc/kafka-javascript';

const createKafka = (brokers: string[]) =>
  new KafkaJS.Kafka({ kafkaJS: { brokers, logLevel: KafkaJS.logLevel.ERROR } });

export interface DeadLetter {
  offset: string;
  key: string | null;
  reason: string;
  group: string;
  source: string;
  value: string;
}

const header = (message: KafkaJS.EachMessagePayload['message'], name: string): string => {
  const value = message.headers?.[name];
  return Array.isArray(value) ? String(value[0]) : String(value ?? '');
};

// Reads a topic until it goes quiet: 2 s after the last message, or 15 s if none arrives (joining
// the consumer group alone takes a few seconds). Enough for an operator's tool.
async function drain(
  brokers: string[],
  topic: string,
  groupId: string,
  onMessage: (message: KafkaJS.EachMessagePayload['message']) => Promise<void>,
): Promise<void> {
  const consumer = createKafka(brokers).consumer({ kafkaJS: { groupId, fromBeginning: true } });
  await consumer.connect();
  await consumer.subscribe({ topics: [topic] });
  const started = Date.now();
  let last: number | undefined;
  await consumer.run({
    eachMessage: async ({ message }) => {
      last = Date.now();
      await onMessage(message);
    },
  });
  const quiet = () =>
    last === undefined ? Date.now() - started > 15_000 : Date.now() - last > 2000;
  while (!quiet()) await new Promise((resolve) => setTimeout(resolve, 200));
  await consumer.disconnect();
}

export async function listDeadLetters(brokers: string[], topic: string): Promise<DeadLetter[]> {
  const letters: DeadLetter[] = [];
  // A throwaway group, so listing never moves the redrive position.
  await drain(brokers, deadLetterTopicOf(topic), `dlq-list-${randomUUID()}`, (message) => {
    letters.push({
      offset: message.offset,
      key: message.key?.toString() ?? null,
      reason: header(message, 'dlq-reason'),
      group: header(message, 'dlq-group'),
      source: `${header(message, 'dlq-source-topic')}/${header(message, 'dlq-source-partition')}@${header(message, 'dlq-source-offset')}`,
      value: message.value?.toString() ?? '',
    });
    return Promise.resolve();
  });
  return letters;
}

// Sends dead letters back to their source topic, once the cause is fixed. The redrive group's
// committed offset remembers how far it got, so running it again resends nothing twice.
export async function redriveDeadLetters(brokers: string[], topic: string): Promise<number> {
  const producer = createKafka(brokers).producer({ kafkaJS: { idempotent: true, acks: -1 } });
  await producer.connect();
  let count = 0;
  try {
    await drain(brokers, deadLetterTopicOf(topic), `dlq-redrive-${topic}`, async (message) => {
      await producer.send({
        topic,
        messages: [{ key: message.key ?? null, value: message.value }],
      });
      count++;
    });
  } finally {
    await producer.disconnect();
  }
  return count;
}
