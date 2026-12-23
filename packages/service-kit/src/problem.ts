import { STATUS_CODES } from 'node:http';
import { PROBLEM_CONTENT_TYPE, type ErrorCode, type Problem } from '@blinkut/contracts';
import {
  Catch,
  HttpException,
  Injectable,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';

export class ProblemException extends HttpException {
  constructor(
    status: number,
    readonly code: ErrorCode,
    readonly detail?: string,
  ) {
    super(detail ?? code, status);
  }
}

function codeFor(status: number): ErrorCode {
  if (status === 401) return 'UNAUTHORIZED';
  if (status === 404) return 'NOT_FOUND';
  if (status === 429) return 'OVERLOADED';
  return status < 500 ? 'VALIDATION_FAILED' : 'INTERNAL';
}

function toProblem(exception: unknown): Problem {
  const status = exception instanceof HttpException ? exception.getStatus() : 500;
  const title = STATUS_CODES[status] ?? 'Error';
  if (exception instanceof ProblemException) {
    return { type: 'about:blank', title, status, code: exception.code, detail: exception.detail };
  }
  if (exception instanceof HttpException) {
    return { type: 'about:blank', title, status, code: codeFor(status), detail: exception.message };
  }
  return { type: 'about:blank', title, status, code: 'INTERNAL' };
}

@Catch()
@Injectable()
export class ProblemFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProblemFilter.name);

  constructor(private readonly adapterHost: HttpAdapterHost) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const problem = toProblem(exception);
    if (problem.status >= 500) this.logger.error(exception);

    const { httpAdapter } = this.adapterHost;
    const response: unknown = host.switchToHttp().getResponse();
    httpAdapter.setHeader(response, 'content-type', PROBLEM_CONTENT_TYPE);
    httpAdapter.reply(response, problem, problem.status);
  }
}
