interface ExamStepperProps {
  currentStep: 1 | 2 | 3;
}

export function ExamStepper({ currentStep }: ExamStepperProps) {
  const steps = [
    { num: 1, label: 'Setup' },
    { num: 2, label: 'Questions & Paper' },
    { num: 3, label: 'Review & Publish' },
  ];

  return (
    <div className="exam-stepper" aria-label="Creation progress">
      {steps.map((step, idx) => {
        const isDone = currentStep > step.num;
        const isActive = currentStep === step.num;
        return (
          <div key={step.num} className="exam-stepper-node">
            <div
              className={`exam-stepper-step ${isActive ? 'is-active' : ''} ${
                isDone ? 'is-done' : ''
              }`}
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
