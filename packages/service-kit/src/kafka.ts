import { KafkaJS } from '@confluentinc/kafka-javascript';

export function createKafka(brokers: string[]): KafkaJS.Kafka {
  return new KafkaJS.Kafka({ kafkaJS: { brokers, logLevel: KafkaJS.logLevel.ERROR } });
}
