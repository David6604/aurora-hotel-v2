// Aurora Hotel — small interactions, no framework.
// 1. Header gains a shadow once you scroll.
// 2. Cards/panels reveal as they enter view.
// 3. Check-out can never be before check-in + 1, and the home search
//    shows the night count live.
(function () {
  var header = document.querySelector('.site-header');
  if (header) {
    var onScroll = function () { header.classList.toggle('scrolled', window.scrollY > 8); };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }

  // Reveal on scroll
  var items = document.querySelectorAll('.card, .panel, .search-card');
  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } });
    }, { threshold: 0.08 });
    items.forEach(function (el) { el.classList.add('reveal'); io.observe(el); });
  }

  // Date linking + live night count on the home search
  var ci = document.getElementById('check_in');
  var co = document.getElementById('check_out');
  var note = document.getElementById('nights-note');
  if (ci && co) {
    var sync = function () {
      if (ci.value) {
        var next = new Date(ci.value + 'T00:00:00');
        next.setDate(next.getDate() + 1);
        co.min = next.toISOString().slice(0, 10);
        if (co.value && co.value <= ci.value) co.value = co.min;
      }
      if (note) {
        if (ci.value && co.value) {
          var nights = Math.round((new Date(co.value) - new Date(ci.value)) / 86400000);
          note.textContent = nights > 0
            ? nights + (nights === 1 ? ' night' : ' nights') + ' · breakfast included · free cancellation up to 48 hours before check-in'
            : 'Check-out must be after check-in.';
        } else {
          note.textContent = 'Pick your dates — the total is shown before you pay anything. No payment is taken now.';
        }
      }
    };
    ci.addEventListener('change', sync);
    co.addEventListener('change', sync);
    sync();
  }
})();
