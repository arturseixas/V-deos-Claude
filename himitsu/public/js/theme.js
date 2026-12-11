// Aplica o tema salvo antes da primeira pintura, para evitar piscar.
document.documentElement.dataset.theme = localStorage.getItem('himitsu:theme') || 'dark';
