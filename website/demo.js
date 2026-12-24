document.addEventListener('DOMContentLoaded', function() {
  // Demo interaction logic
  const demoSteps = document.querySelectorAll('.demo-step');
  const demoPlay = document.getElementById('demo-play');
  const demoReset = document.getElementById('demo-reset');
  const demoContainer = document.getElementById('demo-container');
  let currentStep = 0;
  let animationInterval = null;
  
  function activateStep(index) {
    demoSteps.forEach((step, i) => {
      if (i <= index) {
        step.classList.add('active');
      } else {
        step.classList.remove('active');
      }
    });
  }
  
  function playDemo() {
    if (animationInterval) return;
    currentStep = -1;
    demoSteps.forEach(step => step.classList.remove('active'));
    demoPlay.textContent = '⏸ Playing...';
    demoPlay.disabled = true;
    
    animationInterval = setInterval(() => {
      currentStep++;
      if (currentStep < demoSteps.length) {
        activateStep(currentStep);
        // Scroll to current step
        demoSteps[currentStep].scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else {
        clearInterval(animationInterval);
        animationInterval = null;
        demoPlay.textContent = '▶ Play demonstration';
        demoPlay.disabled = false;
        // Show alternatives
        document.getElementById('demo-alternatives').style.display = 'block';
      }
    }, 2500);
  }
  
  function resetDemo() {
    if (animationInterval) {
      clearInterval(animationInterval);
      animationInterval = null;
    }
    currentStep = 0;
    demoSteps.forEach(step => step.classList.remove('active'));
    demoPlay.textContent = '▶ Play demonstration';
    demoPlay.disabled = false;
    document.getElementById('demo-alternatives').style.display = 'none';
  }
  
  if (demoPlay) demoPlay.addEventListener('click', playDemo);
  if (demoReset) demoReset.addEventListener('click', resetDemo);
  
  // Mobile navigation
  const toggle = document.querySelector(".menu");
  const nav = document.querySelector("#nav");
  if (toggle && nav) {
    toggle.addEventListener("click", () => {
      const open = toggle.getAttribute("aria-expanded") === "true";
      toggle.setAttribute("aria-expanded", String(!open));
      nav.classList.toggle("open", !open);
    });
    nav.querySelectorAll("a").forEach(a => a.addEventListener("click", () => {
      toggle.setAttribute("aria-expanded", "false");
      nav.classList.remove("open");
    }));
  }
  
  // Year update
  const year = document.querySelector("#year");
  if (year) year.textContent = String(new Date().getFullYear());
});
