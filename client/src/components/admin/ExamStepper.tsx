import { useNavigate } from 'react-router-dom';

interface ExamStepperProps {
  currentStep: 1 | 2 | 3;
  examId?: string;
}

export function ExamStepper({ currentStep, examId }: ExamStepperProps) {
  const navigate = useNavigate();

  const steps = [
    { num: 1, label: 'Setup', path: examId ? `/dashboard/exams/${examId}` : undefined },
    { num: 2, label: 'Questions & Paper', path: examId ? `/dashboard/exams/${examId}/builder` : undefined },
    { num: 3, label: 'Review & Publish', path: examId ? `/dashboard/exams/${examId}` : undefined },
  ];

  return (
    <div className="exam-stepper" aria-label="Creation progress">
      {steps.map((step, idx) => {
        const isDone = currentStep > step.num;
        const isActive = currentStep === step.num;
        const isClickable = isDone && !!step.path && step.num !== currentStep;

        return (
          <div key={step.num} className="exam-stepper-node">
            <div
              className={`exam-stepper-step ${isActive ? 'is-active' : ''} ${isDone ? 'is-done' : ''} ${isClickable ? 'is-clickable' : ''}`}
              onClick={() => {
                if (isClickable && step.path) navigate(step.path);
              }}
              role={isClickable ? 'button' : undefined}
              tabIndex={isClickable ? 0 : undefined}
              onKeyDown={(e) => {
                if (isClickable && step.path && (e.key === 'Enter' || e.key === ' ')) {
                  navigate(step.path);
                }
              }}
              title={isClickable ? `Go back to ${step.label}` : undefined}
              style={isClickable ? { cursor: 'pointer' } : undefined}
            >
              <span className="exam-stepper-badge">{isDone ? '✓' : step.num}</span>
              <span className="exam-stepper-label">{step.label}</span>
            </div>
            {idx < steps.length - 1 && (
              <span className={`exam-stepper-line ${isDone ? 'is-done' : ''}`} />
            )}
          </div>
        );
      })}
    </div>
  );
}
