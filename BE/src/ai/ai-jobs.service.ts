import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { AiService } from './ai.service';

const AI_SECTIONS = [
  'CONTENT',
  'ANSWERS',
  'EXPLANATION',
  'CLASSIFICATION',
  'QUALITY_REVIEW',
  'RISK_ASSESSMENT',
] as const;

type AISectionValue = (typeof AI_SECTIONS)[number];

type AiTaskType = 'single-question' | 'exam-questions' | 'draft-section' | 'exam-quality-review' | 'exam-risk-assessment' | 'question-improvement' | 'proctoring-evidence' | 'question-duplicate-analysis' | 'autonomous-exam-audit';

interface CreateAiJobParams {
  task: AiTaskType;
  draftId?: string | null;
  questionVersionId?: string | null;
  examId?: string | null;
  submissionId?: string | null;
  section?: AISectionValue | string | null;
  payload: Record<string, any>;
  requestedBy?: string | null;
}

@Injectable()
export class AiJobsService {
  private readonly logger = new Logger(AiJobsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queueService: QueueService,
    private readonly aiService: AiService,
  ) {}

  private normalizeSection(section?: AISectionValue | string | null): AISectionValue {
    const normalized = String(section || '').trim().toUpperCase();
    return AI_SECTIONS.includes(normalized as AISectionValue)
      ? (normalized as AISectionValue)
      : 'CONTENT';
  }

  async createJob(params: CreateAiJobParams) {
    this.logger.log(`[AI Jobs] createJob: task=${params.task}, requestedBy=${params.requestedBy}, section=${params.section}, provider=${this.aiService.getProviderStatus().provider}`);

    // Read from AiService (backed by Redis) rather than process.env.AI_PROVIDER
    // directly — the latter is a static boot-time value and never reflects a
    // live provider switch made via /ai-status/switch-provider, which would
    // stamp every job record with a stale provider/model forever.
    const { provider, model } = this.aiService.getProviderStatus();
    const section = this.normalizeSection(params.section);

    const record = await this.prisma.aIGenerationRecord.create({
      data: {
        draftId: params.draftId ?? null,
        questionVersionId: params.questionVersionId ?? null,
        examId: params.examId ?? null,
        submissionId: params.submissionId ?? null,
        section,
        status: 'QUEUED',
        reviewStatus: 'PENDING',
        provider,
        model,
        prompt: {
          task: params.task,
          payload: params.payload,
          requestedBy: params.requestedBy ?? null,
          context: params.payload?.context ?? {},
        },
      },
    });

    this.logger.log(`[AI Jobs] createJob: DB record created id=${record.id}, status=QUEUED, provider=${provider}, model=${model}`);

    try {
      await this.queueService.enqueueAiGeneration({
        jobId: record.id,
        task: params.task,
        draftId: params.draftId ?? null,
        questionVersionId: params.questionVersionId ?? null,
        examId: params.examId ?? null,
        submissionId: params.submissionId ?? null,
        section,
        payload: params.payload,
      });
      this.logger.log(`[AI Jobs] createJob: enqueued to queue successfully jobId=${record.id}`);
    } catch (error: any) {
      this.logger.error(`[AI Jobs] createJob: enqueue FAILED jobId=${record.id}, error=${error?.message || error}`);
      const message = 'Không thể đưa yêu cầu AI vào hàng đợi. Vui lòng thử lại sau.';
      await this.prisma.aIGenerationRecord.update({
        where: { id: record.id },
        data: { status: 'FAILED', errorMessage: String(error?.message || message) },
      });
      throw new ServiceUnavailableException({ code: 'AI_QUEUE_UNAVAILABLE', message });
    }

    return record;
  }

  async createBlockedJob(params: CreateAiJobParams & { blockedOutput: Record<string, any> }) {
    this.logger.warn(`[AI Jobs] createBlockedJob: task=${params.task}, requestedBy=${params.requestedBy}, reason=${params.blockedOutput.reason}, offending=${params.blockedOutput.offendingKeywords?.join(', ')}`);

    const { provider, model } = this.aiService.getProviderStatus();
    const section = this.normalizeSection(params.section);

    const record = await this.prisma.aIGenerationRecord.create({
      data: {
        draftId: params.draftId ?? null,
        questionVersionId: params.questionVersionId ?? null,
        examId: params.examId ?? null,
        submissionId: params.submissionId ?? null,
        section,
        status: 'SUCCEEDED',
        reviewStatus: 'REJECTED',
        provider,
        model,
        output: params.blockedOutput,
        completedAt: new Date(),
        prompt: {
          task: params.task,
          payload: params.payload,
          requestedBy: params.requestedBy ?? null,
          context: params.payload?.context ?? {},
        },
      },
    });

    this.logger.warn(`[AI Jobs] createBlockedJob: DB record created id=${record.id}, reviewStatus=REJECTED`);
    return record;
  }
}
