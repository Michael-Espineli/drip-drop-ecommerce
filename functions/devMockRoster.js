const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
const LEGACY_ROUTE_COUNTS = [
  [6, 5, 4], [4, 7, 4], [5, 4, 6], [7, 4, 4], [4, 5, 6],
];
const STOPS_PER_TECHNICIAN = [
  [7, 6, 5], [4, 2, 6], [6, 7, 3], [2, 5, 7], [6, 5, 4],
];
const technicians = [
  ['Maya', 'Chen'], ['Jordan', 'Rivera'], ['Avery', 'Patel'],
];

const customers = [
  ['Frodo', 'Baggins', 'Bag End'], ['Samwise', 'Gamgee', 'Shire'], ['Leia', 'Organa', 'Alderaan'],
  ['Luke', 'Skywalker', 'Tatooine'], ['Peter', 'Parker', 'Queens'], ['Kamala', 'Khan', 'Jersey City'],
  ['Bilbo', 'Baggins'], ['Meriadoc', 'Brandybuck'], ['Peregrin', 'Took'], ['Rosie', 'Cotton'],
  ['Lobelia', 'Sackville-Baggins'], ['Fredegar', 'Bolger'], ['Farmer', 'Maggot'], ['Barliman', 'Butterbur'],
  ['Tom', 'Bombadil'], ['Aragorn', 'Elessar'], ['Arwen', 'Undómiel'], ['Gimli', 'Gloin'],
  ['Legolas', 'Greenleaf'], ['Boromir', 'Gondor'], ['Faramir', 'Gondor'], ['Eowyn', 'Rohan'],
  ['Eomer', 'Rohan'], ['Theoden', 'Rohan'], ['Galadriel', 'Lothlorien'], ['Celeborn', 'Lothlorien'],
  ['Elrond', 'Rivendell'], ['Haldir', 'Lorien'], ['Bard', 'Laketown'], ['Beorn', 'Carrock'],
  ['Han', 'Solo'], ['Lando', 'Calrissian'], ['Padme', 'Amidala'], ['Anakin', 'Skywalker'],
  ['Obi-Wan', 'Kenobi'], ['Qui-Gon', 'Jinn'], ['Ahsoka', 'Tano'], ['Ezra', 'Bridger'],
  ['Sabine', 'Wren'], ['Hera', 'Syndulla'], ['Kanan', 'Jarrus'], ['Jyn', 'Erso'],
  ['Cassian', 'Andor'], ['Bodhi', 'Rook'], ['Finn', 'Jakku'], ['Rey', 'Skywalker'],
  ['Poe', 'Dameron'], ['Rose', 'Tico'], ['Mon', 'Mothma'], ['Wedge', 'Antilles'],
  ['Din', 'Djarin'], ['Bo-Katan', 'Kryze'], ['Boba', 'Fett'], ['Fennec', 'Shand'],
  ['Tony', 'Stark'], ['Pepper', 'Potts'], ['Steve', 'Rogers'], ['Sam', 'Wilson'],
  ['Bucky', 'Barnes'], ['Natasha', 'Romanoff'], ['Clint', 'Barton'], ['Bruce', 'Banner'],
  ['Jennifer', 'Walters'], ['Wanda', 'Maximoff'], ['Pietro', 'Maximoff'], ['Stephen', 'Strange'],
  ['Wong', 'Kamar-Taj'], ['Scott', 'Lang'], ['Hope', 'Van Dyne'], ['Hank', 'Pym'],
  ['Janet', 'Van Dyne'], ['Carol', 'Danvers'], ['Monica', 'Rambeau'], ['Miles', 'Morales'],
  ['Gwen', 'Stacy'],
];

function weekdayIndex(stamp) {
  const utc = Date.UTC(Number(stamp.slice(0, 4)), Number(stamp.slice(4, 6)) - 1, Number(stamp.slice(6)));
  return new Date(utc).getUTCDay() - 1;
}

module.exports = { WEEKDAYS, STOPS_PER_TECHNICIAN, LEGACY_ROUTE_COUNTS, technicians, customers, weekdayIndex };
