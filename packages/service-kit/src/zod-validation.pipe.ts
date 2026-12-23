import type { PipeTransform } from '@nestjs/common';
import { z } from 'zod';
import { ProblemException } from './problem.js';

export class ZodValidationPipe<T extends z.ZodType> implements PipeTransform<unknown, z.output<T>> {
  constructor(private readonly schema: T) {}

  transform(value: unknown): z.output<T> {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      throw new ProblemException(400, 'VALIDATION_FAILED', z.prettifyError(result.error));
    }
    return result.data;
  }
}
