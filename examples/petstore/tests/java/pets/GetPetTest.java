package pets;

import static com.example.petstore.runtime.Assert.assertEquals;
import static com.example.petstore.runtime.Assert.assertThrows;

import com.example.petstore.NotFoundException;
import com.example.petstore.PetstoreClient;
import com.example.petstore.runtime.Test;
import com.example.petstore.testing.PetstoreExamples;
import com.example.petstore.testing.PetstoreMock;
import java.util.Map;

public class GetPetTest {
    @Test
    public void returnsThePetAndSendsTheApiKey() {
        PetstoreMock mock = PetstoreMock.create((builder) -> builder.apiKey("secret"));
        mock.getPet().returns(PetstoreExamples.pet().id("p1").name("Rex").build());

        assertEquals("Rex", mock.client().getPet("p1").name());
        assertEquals("Bearer secret", mock.getPet().calls().get(0).header("authorization"));
    }

    @Test
    public void turnsA404IntoNotFoundException() {
        PetstoreMock mock = PetstoreMock.create();
        mock.getPet().fails(404, Map.of("message", "no such pet"));
        PetstoreClient client = mock.client();

        assertThrows(NotFoundException.class, () -> client.getPet("missing"));
    }
}
