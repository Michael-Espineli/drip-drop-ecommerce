import { BodyOfWater } from './BodyOfWater';

test.each([
  ['missing status', {}, true],
  ['null status', { isActive: null }, true],
  ['legacy inactive status', { active: false }, false],
  ['explicit inactive status', { isActive: false, active: true }, false],
  ['explicit active status', { isActive: true, active: false }, true],
  ['text status', { isActive: ' No ' }, false],
  ['numeric status', { isActive: 0 }, false],
  ['invalid status with a legacy value', { isActive: '', active: '0' }, false],
])('reads %s and writes a boolean isActive', (_, status, expected) => {
  const body = BodyOfWater.fromFirestore({
    id: 'pool',
    data: () => ({
      name: 'Main Pool',
      gallons: '16000',
      material: 'Plaster',
      customerId: 'customer',
      serviceLocationId: 'location',
      ...status,
    }),
  });

  expect(body).toMatchObject({ id: 'pool', serviceLocationId: 'location', isActive: expected });
  expect(body.toFirestore().isActive).toBe(expected);
  expect(body.toFirestore()).not.toHaveProperty('active');
});
