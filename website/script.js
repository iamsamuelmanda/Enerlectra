const toggle=document.querySelector(".menu");const nav=document.querySelector("#nav");if(toggle&&nav){toggle.addEventListener("click",()=>{const open=toggle.getAttribute("aria-expanded")==="true";toggle.setAttribute("aria-expanded",String(!open));nav.classList.toggle("open",!open)});nav.querySelectorAll("a").forEach(a=>a.addEventListener("click",()=>{toggle.setAttribute("aria-expanded","false");nav.classList.remove("open")}))}const year=document.querySelector("#year");if(year)year.textContent=String(new Date().getFullYear());
const orbit=document.querySelector(".orbit");const rings=document.querySelector(".rings");if(orbit&&rings&&!window.matchMedia("(prefers-reduced-motion: reduce)").matches){let frame=0;const reset=()=>{rings.style.setProperty("--tilt-x","0deg");rings.style.setProperty("--tilt-y","0deg");rings.style.setProperty("--pointer-x","0");rings.style.setProperty("--pointer-y","0");orbit.classList.remove("is-active")};orbit.addEventListener("pointermove",event=>{const rect=orbit.getBoundingClientRect();const x=(event.clientX-rect.left)/rect.width-.5;const y=(event.clientY-rect.top)/rect.height-.5;rings.style.setProperty("--tilt-x",(x*9).toFixed(2)+"deg");rings.style.setProperty("--tilt-y",(-y*9).toFixed(2)+"deg");rings.style.setProperty("--pointer-x",x.toFixed(3));rings.style.setProperty("--pointer-y",y.toFixed(3));orbit.classList.add("is-active")});orbit.addEventListener("pointerleave",reset);orbit.addEventListener("pointerdown",event=>{if(event.pointerType!=="touch")return;orbit.classList.add("is-active");rings.style.setProperty("--tilt-x","4deg");rings.style.setProperty("--tilt-y","-4deg");window.clearTimeout(frame);frame=window.setTimeout(reset,900)});}
const readingExample = document.querySelector('.ellie-reading');
if (readingExample) {
  const result = readingExample.querySelector('#ellie-reading-result');
  readingExample.addEventListener('change', (event) => {
    const choice = event.target;
    if (!(choice instanceof HTMLInputElement) || choice.name !== 'sample-reading' || !result) return;
    result.textContent = choice.value === 'reading'
      ? 'Sample result: verified. The dated reading supports closing the case.'
      : 'Not verified. Finishing a visit does not confirm that the battery is charging.';
  });
}
