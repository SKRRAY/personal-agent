export type AgentEvent =
  | {
      type: 'session';
      sessionId: string;
      runId: string;
      provider: string;
      model: string;
    }
  | {
      type: 'step';
      step: number;
      maxSteps: number;
    }
  | {
      type: 'thought';
      step: number;
      text: string;
    }
  | {
      type: 'tool_call';
      step: number;
      callId: string;
      name: string;
      arguments: Record<string, unknown>;
    }
  | {
      type: 'tool_result';
      step: number;
      callId: string;
      name: string;
      ok: boolean;
      output: string;
    }
  | {
      type: 'delta';
      text: string;
    }
  | {
      type: 'done';
      sessionId: string;
      runId: string;
      steps: number;
      status: 'completed' | 'max_steps';
      finalAnswer: string;
    }
  | {
      type: 'error';
      sessionId: string;
      runId: string;
      message: string;
    };
