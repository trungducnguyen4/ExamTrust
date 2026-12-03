import { Body, Controller, Get, Logger, NotFoundException, Param, Post, Request, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { GenerateQuestionDto, GenerateExamQuestionsDto, SuggestSimilarTopicsDto } from './dto/generate-question.dto';
import { VerifyApiKeyDto } from './dto/verify-api-key.dto';
import { AiJobsService } from './ai-jobs.service';
import { AiService } from './ai.service';
import { TopicGuardrailsService } from './topic-guardrails.service';
import { ExamAuditService } from './langgraph/exam-audit.service';
import { AISection } from '../questions-v2/dto/question-draft.dto';
import { AccessPolicyService } from '../common/services/access-policy.service';
import { PrismaService } from '../prisma/prisma.service';

@ApiTags('AI')
@ApiBearerAuth('access-token')
@Controller('ai')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('LECTURER', 'ADMIN')
export class AiController {
  private readonly logger = new Logger(AiController.name);

  constructor(
    private readonly aiJobsService: AiJobsService,
    private readonly aiService: AiService,
    private readonly accessPolicy: AccessPolicyService,
    private readonly prisma: PrismaService,
    private readonly examAuditService: ExamAuditService,
    private readonly topicGuardrails: TopicGuardrailsService,
  ) {}

  private async assertCourseContext(data: { courseId?: string; context?: Record<string, any> }, user: any) {
    const courseId = String(data?.courseId || data?.context?.courseId || '').trim();
    if (courseId) {
      this.logger.log(`[AI Controller] assertCourseContext: userId=${user?.id}, role=${user?.role}, courseId=${courseId}`);
      await this.accessPolicy.assertInstructorCanAccessCourse(courseId, user);
    }
  }

  @Post('generate-question')
  async generateQuestion(@Body() dto: GenerateQuestionDto, @Request() req) {
    this.logger.log(`[AI Controller] generateQuestion: userId=${req.user?.id}, role=${req.user?.role}, prompt="${dto.prompt?.substring(0, 80)}...", courseId=${dto.context?.courseId || dto.courseName || 'N/A'}`);

    await this.assertCourseContext(dto, req.user);

    // Fast-fail topic guardrail check directly at tool/controller logic layer
    const guardrailCheck = this.topicGuardrails.validateTopicScope({
      prompt: dto.prompt,
      courseName: dto.courseName,
      courseCode: dto.context?.courseCode,
      courseDescription: dto.context?.courseDescription,
      topicName: dto.context?.topicName,
    });

    if (!guardrailCheck.allowed) {
      this.logger.warn(`[AI Controller] generateQuestion BLOCKED by guardrail: userId=${req.user?.id}, reason=${guardrailCheck.reason}, offending=${guardrailCheck.offendingKeywords.join(', ')}`);
      const blockedRecord = await this.aiJobsService.createBlockedJob({
        task: 'single-question',
        section: AISection.CONTENT,
        payload: {
          prompt: dto.prompt,
          questionType: dto.questionType,
          difficulty: dto.difficulty,
          language: dto.language,
          courseName: dto.courseName,
          useCase: dto.useCase,
          context: dto.context || {},
        },
        requestedBy: req.user.id,
        blockedOutput: {
          guardrailBlocked: true,
          offendingKeywords: guardrailCheck.offendingKeywords,
          detectedDomain: guardrailCheck.detectedDomain,
          courseDomain: guardrailCheck.courseDomain,
          reason: guardrailCheck.reason,
          suggestion: guardrailCheck.suggestion,
          content: `[BỊ TỪ CHỐI DO LỆCH PHẠM VI HỌC PHẦN]: ${guardrailCheck.reason}`,
          explanation: guardrailCheck.suggestion,
        },
      });

      return { jobId: blockedRecord.id, status: blockedRecord.status };
    }

    this.logger.log(`[AI Controller] generateQuestion guardrail PASSED: userId=${req.user?.id}, creating job...`);
    const job = await this.aiJobsService.createJob({
      task: 'single-question',
      section: AISection.CONTENT,
      payload: {
        prompt: dto.prompt,
        questionType: dto.questionType,
        difficulty: dto.difficulty,
        language: dto.language,
        courseName: dto.courseName,
        useCase: dto.useCase,
        context: dto.context || {},
      },
      requestedBy: req.user.id,
    });

    this.logger.log(`[AI Controller] generateQuestion job created: jobId=${job.id}, status=${job.status}`);
    return { jobId: job.id, status: job.status };
  }

  @Post('generate-exam-questions')
  async generateExamQuestions(@Body() dto: GenerateExamQuestionsDto, @Request() req) {
    this.logger.log(`[AI Controller] generateExamQuestions: userId=${req.user?.id}, role=${req.user?.role}, prompt="${dto.prompt?.substring(0, 80)}...", count=${dto.questionCount}, courseId=${dto.context?.courseId || dto.courseName || 'N/A'}`);

    await this.assertCourseContext(dto, req.user);

    // Fast-fail topic guardrail check directly at tool/controller logic layer
    const guardrailCheck = this.topicGuardrails.validateTopicScope({
      prompt: dto.prompt,
      courseName: dto.courseName,
      courseCode: dto.context?.courseCode,
      courseDescription: dto.context?.courseDescription,
      topicName: dto.context?.topicName,
    });

    if (!guardrailCheck.allowed) {
      this.logger.warn(`[AI Controller] generateExamQuestions BLOCKED by guardrail: userId=${req.user?.id}, reason=${guardrailCheck.reason}, offending=${guardrailCheck.offendingKeywords.join(', ')}`);
      const blockedRecord = await this.aiJobsService.createBlockedJob({
        task: 'exam-questions',
        section: AISection.CONTENT,
        payload: {
          prompt: dto.prompt,
          questionCount: dto.questionCount,
          difficulty: dto.difficulty,
          questionType: dto.questionType,
          language: dto.language,
          courseName: dto.courseName,
          useCase: dto.useCase,
          context: dto.context || {},
        },
        requestedBy: req.user.id,
        blockedOutput: {
          guardrailBlocked: true,
          offendingKeywords: guardrailCheck.offendingKeywords,
          detectedDomain: guardrailCheck.detectedDomain,
          courseDomain: guardrailCheck.courseDomain,
          reason: guardrailCheck.reason,
          suggestion: guardrailCheck.suggestion,
          content: `[BỊ TỪ CHỐI DO LỆCH PHẠM VI HỌC PHẦN]: ${guardrailCheck.reason}`,
          explanation: guardrailCheck.suggestion,
        },
      });

      return { jobId: blockedRecord.id, status: blockedRecord.status };
    }

    this.logger.log(`[AI Controller] generateExamQuestions guardrail PASSED: userId=${req.user?.id}, creating job...`);
    const job = await this.aiJobsService.createJob({
      task: 'exam-questions',
      section: AISection.CONTENT,
      payload: {
        prompt: dto.prompt,
        questionCount: dto.questionCount,
        difficulty: dto.difficulty,
        questionType: dto.questionType,
        language: dto.language,
        courseName: dto.courseName,
        useCase: dto.useCase,
        context: dto.context || {},
      },
      requestedBy: req.user.id,
    });

    this.logger.log(`[AI Controller] generateExamQuestions job created: jobId=${job.id}, status=${job.status}`);
    return { jobId: job.id, status: job.status };
  }

  @Post('suggest-similar-topics')
  async suggestSimilarTopics(@Body() dto: SuggestSimilarTopicsDto, @Request() req) {
    await this.accessPolicy.assertInstructorCanAccessCourse(dto.courseId, req.user);
    const course = await this.prisma.course.findUnique({
      where: { id: dto.courseId },
      select: {
        id: true,
        code: true,
        name: true,
        description: true,
        topics: { select: { id: true, name: true }, orderBy: { name: 'asc' } },
      },
    });

    // AccessPolicy above already gives the project-standard 404/403 response.
    // Keep this guard for type safety if a concurrent course deletion occurs.
    if (!course) throw new NotFoundException('Không tìm thấy khóa học');

    return this.aiService.suggestSimilarTopics({
      topicName: dto.topicName,
      topicDescription: dto.topicDescription,
      existingTopics: course.topics,
      language: dto.language,
      context: {
        courseId: course.id,
        courseCode: course.code,
        courseName: course.name,
        courseDescription: course.description || undefined,
      },
    });
  }

  @Post('verify-key')
  async verifyApiKey(@Body() dto: VerifyApiKeyDto) {
    return this.aiService.verifyApiKey(dto);
  }

  @Post('detect-key')
  detectKey(@Body('apiKey') apiKey: string) {
    return this.aiService.detectApiKeyProvider(apiKey || '');
  }


  @Post('exams/:examId/autonomous-audit')
  async triggerAutonomousExamAudit(
    @Param('examId') examId: string,
    @Body() body: { maxIterations?: number },
    @Request() req,
  ) {
    const exam = await this.prisma.exam.findUnique({
      where: { id: examId },
      select: { id: true, courseId: true, title: true },
    });
    if (!exam) throw new NotFoundException('Không tìm thấy bài thi');
    if (exam.courseId) {
      await this.accessPolicy.assertInstructorCanAccessCourse(exam.courseId, req.user);
    }

    const job = await this.aiJobsService.createJob({
      task: 'autonomous-exam-audit',
      section: AISection.CONTENT,
      payload: {
        examId,
        maxIterations: body?.maxIterations || 2,
        requestedBy: req.user.id,
      },
      requestedBy: req.user.id,
    });

    return { jobId: job.id, status: job.status, examId, title: exam.title };
  }


  @Get('jobs/:id')
  async getAiJobStatus(@Param('id') id: string) {
    const job = await this.prisma.aIGenerationRecord.findUnique({
      where: { id },
      select: {
        id: true,
        status: true,
        output: true,
        errorMessage: true,
        completedAt: true,
        createdAt: true,
      },
    });
    if (!job) {
      throw new NotFoundException('Không tìm thấy thông tin công việc AI');
    }
    return job;
  }

  @Post('exams/:examId/apply-audit-improvements')
  async applyAuditImprovements(
    @Param('examId') examId: string,
    @Body()
    body: {
      improvements: Array<{
        questionId: string;
        improvedContent: string;
        improvedOptions?: any;
        improvedExplanation?: string;
      }>;
      saveMode?: 'EXAM' | 'QUESTION_BANK';
    },
    @Request() req,
  ) {
    const exam = await this.prisma.exam.findUnique({
      where: { id: examId },
      select: { id: true, courseId: true },
    });
    if (!exam) throw new NotFoundException('Không tìm thấy bài thi');
    if (exam.courseId) {
      await this.accessPolicy.assertInstructorCanAccessCourse(exam.courseId, req.user);
    }

    return this.examAuditService.applyAuditImprovements({
      examId,
      improvements: body.improvements || [],
      userId: req.user.id,
      userRole: req.user.role,
      saveMode: body.saveMode,
    });
  }

}
