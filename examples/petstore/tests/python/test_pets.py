import unittest

from petstore_sdk import NotFoundError
from petstore_sdk.testing import examples, mock_client


class GetPetTest(unittest.TestCase):
    def test_returns_the_pet_and_sends_the_api_key(self):
        client, mock = mock_client(api_key="secret")
        mock.get_pet.returns(examples.Pet(id="p1", name="Rex"))

        pet = client.get_pet("p1")

        self.assertEqual(pet.name, "Rex")
        self.assertEqual(mock.get_pet.calls[0].header("authorization"), "Bearer secret")

    def test_turns_a_404_into_not_found_error(self):
        client, mock = mock_client()
        mock.get_pet.fails(404, {"message": "no such pet"})

        with self.assertRaises(NotFoundError):
            client.get_pet("missing")


if __name__ == "__main__":
    unittest.main()
